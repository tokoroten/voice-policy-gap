// 一括分析：声のデータセットを制度の索引と照合し、声ごと（分割したときは困りごとごと）の区分と根拠を出す（design.md 4章 E〜G）。
import type { Config } from "./config.ts";
import { Embedder } from "./embed.ts";
import { embedHyde, hydeAll, type HydeDoc } from "./hyde.ts";
import { judgeBatched, categorize, mergeJudgments, needsResearch, type JudgeOutput } from "./judge.ts";
import { Llm, Refusal } from "./llm.ts";
import { assertSameModel, type ProgramIndex } from "./programIndex.ts";
import { rrf, type RouteName } from "./search.ts";
import { splitVoices, unitText } from "./split.ts";
import type { VoiceResult, VoiceSet, VoiceUnit } from "./types.ts";
import { log, pool } from "./util.ts";

export interface AnalyzeOptions {
  /** 判定までせず、検索だけで止める */
  searchOnly?: boolean;
  /** 設定の split.enabled を上書きする */
  split?: boolean;
  /** 固定した困りごと（分割の結果）を使い、分割をやり直さない。再現性のため（分割は実行のたびに揺れる） */
  units?: VoiceUnit[];
  /** 固定した HyDE（freeze-hyde.ts が作る。困りごとの id → 案内文）。ある分は作り直さない。再現性のため（HyDE は実行のたびに揺れる） */
  hyde?: Record<string, HydeDoc[] | null>;
  onProgress?: (stage: string, done: number, total: number) => void;
}

/** 照合の単位。分割しないときは声1件、分割したときは困りごと1件 */
interface Item {
  id: string;
  voiceId: string;
  topic?: string;
  /** HyDE・判定に渡す文章 */
  text: string;
  /** 声 ↔ 逆HyDE、声 ↔ 制度の経路で埋め込む文章 */
  embedText: string;
  unit?: VoiceUnit;
}

export async function analyze(set: VoiceSet, ix: ProgramIndex, config: Config, llm: Llm, embedder: Embedder, opt: AnalyzeOptions = {}): Promise<VoiceResult[]> {
  assertSameModel(ix, config);
  const voices = set.voices;
  const doSplit = opt.split ?? config.split.enabled;
  log(`声 ${voices.length}件（${set.sensitivity}${set.publishable ? "" : "、公開不可"}）× 制度 ${ix.programs.length}件${doSplit ? "、困りごとごとに分ける" : ""}`);

  // E. 整形：困りごとごとに分ける
  const done: VoiceResult[] = [];
  let items: Item[];
  if (doSplit) {
    const fixedIds = new Set(voices.map((v) => v.id));
    const { units, refused } = opt.units
      ? { units: opt.units.filter((u) => fixedIds.has(u.voiceId)), refused: [] as string[] }
      : await splitVoices(voices, set.sensitivity, "private", config, llm);
    if (opt.units) log(`  固定した困りごとを使います（${units.length}件。分割はしない）`);
    if (refused.length) log(`  分割を拒否された声 ${refused.length}件（分けずに照合します）`);
    const has = new Set(units.map((u) => u.voiceId));
    // 困りごとが取り出せなかった声と、私的な悩みと見た困りごとは、照合せずに対象外にする
    for (const v of voices) if (!has.has(v.id)) done.push({ id: `${v.id}#0`, voiceId: v.id, topic: v.topic, category: "対象外（私的な悩み）", judgments: [], searched: 0, candidates: [], error: "困りごとなし" });
    for (const u of units.filter((u) => !u.policy_relevant)) done.push({ ...unitResultBase(u), category: "対象外（私的な悩み）", policy_relevant: false, judgments: [], searched: 0, candidates: [] });
    items = units.filter((u) => u.policy_relevant).map((u) => ({ id: u.id, voiceId: u.voiceId, topic: u.topic, text: unitText(u), embedText: [u.text, u.context].filter(Boolean).join("\n"), unit: u }));
    log(`  困りごと ${units.length}件（照合する ${items.length}件）`);
  } else {
    items = voices.map((v) => ({ id: v.id, voiceId: v.id, topic: v.topic, text: v.text, embedText: v.text }));
  }

  // F. 検索：HyDE → 埋め込み → 3通りの検索 → RRF
  const fixedHyde = opt.hyde ?? {};
  const toMake = items.filter((v) => !(v.id in fixedHyde));
  if (opt.hyde) log(`  固定した HyDE を使います（${items.length - toMake.length}件。新しく作る ${toMake.length}件）`);
  const hyde = new Map<string, HydeDoc[] | null>([...items.filter((v) => v.id in fixedHyde).map((v) => [v.id, fixedHyde[v.id]!] as const), ...(await hydeAll(toMake, set.sensitivity, "private", config, llm))]);
  const vVecs = await embedder.embed(items.map((v) => v.embedText), "voice", doSplit ? "困りごと" : "声");
  const hById = await embedHyde(hyde, (t) => embedder.embed(t, "hyde", "HyDE の案内文"));
  const depth = config.search.researchTopK;
  const searched = items.map((v, i) => {
    const routes = ix.index.searchRoutes({ voice: vVecs[i]!, hyde: hById.get(v.id) ?? null }, config.hyde.combine);
    return rrf(routes, Object.keys(routes) as RouteName[], config.search.rrfK, config.search.weights).slice(0, depth);
  });
  const baseOf = (v: Item, i: number) => ({ ...(v.unit ? unitResultBase(v.unit) : { id: v.id, voiceId: v.voiceId, topic: v.topic }), candidates: searched[i]!, hyde: hyde.get(v.id) ?? null });
  if (opt.searchOnly) return done.concat(items.map((v, i) => ({ ...baseOf(v, i), category: "判定不能" as const, judgments: [], searched: 0, error: "searchOnly" })));

  // G. 判定：上位 k 件 → 漏れになりそうなら k を広げて判定し直す
  const k = config.search.judgeTopK;
  const judged = await pool(items, config.llm.concurrency, async (v, i): Promise<VoiceResult> => {
    const cands = searched[i]!;
    const progs = (from: number, to: number) => cands.slice(from, to).flatMap((c) => ix.byId.get(c.pid) ?? []);
    const base = baseOf(v, i);
    try {
      const first = await judgeBatched(v.text, progs(0, k), set.sensitivity, "private", config, llm, ix.programs);
      let out: JudgeOutput = first.out;
      let n = Math.min(k, cands.length);
      if (needsResearch(categorize(out)) && cands.length > k && depth > k) {
        const second = await judgeBatched(v.text, progs(k, depth), set.sensitivity, "private", config, llm, ix.programs);
        out = mergeJudgments([out, second.out]);
        n = Math.min(depth, cands.length);
      }
      // split v2：③ の根拠は、判定ではなく分割（元の声からの引用）で決める
      if (v.unit?.awareness) out.unaware = v.unit.awareness !== "none";
      return { ...base, ...out, category: categorize(out), searched: n, model: first.model };
    } catch (e) {
      if (e instanceof Refusal) return { ...base, category: "判定不能", judgments: [], searched: 0, error: e.message };
      throw e;
    }
  }, (n) => {
    opt.onProgress?.("judge", n, items.length);
    if (n % 20 === 0) log(`  判定 ${n}/${items.length}`);
  });
  // 元の声の順に並べる
  const order = new Map(voices.map((v, i) => [v.id, i]));
  return done.concat(judged).sort((a, b) => (order.get(a.voiceId ?? a.id)! - order.get(b.voiceId ?? b.id)!) || a.id.localeCompare(b.id, "en", { numeric: true }));
}

function unitResultBase(u: VoiceUnit) {
  const { id, voiceId, topic, ...unit } = u;
  return { id, voiceId, topic, unit };
}
