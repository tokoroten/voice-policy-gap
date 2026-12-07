// 集計：区分ごとの件数、主題別の表、要件の壁、① の困りごと（design.md 7.3 のレポートの中身）。
// 数字は必ずここから出す。声の原文は含めない（needs と unmet_need は判定で書かせた言い換え）。
import type { ProgramIndex } from "./programIndex.ts";
import { CATEGORIES, type Category, type VoiceResult } from "./types.ts";

export interface RequirementWall {
  programId: string;
  programName: string;
  /** 外れた元の声の数（分割したとき、同じ声の困りごとは事情を共有するので、1つの声を1回と数える） */
  count: number;
  /** 外れた（困りごと × 制度）の組の数 */
  pairs: number;
  /** 内容が合うと判定された（困りごと × 制度）の組の数。外れた割合の分母 */
  fitPairs: number;
  /** 外れた要件の原文の引用と、その回数（組の数）と、元の声の数 */
  requirements: { text: string; count: number; voices?: number }[];
  /** 外れた元の声の id（声の原文は持たない） */
  voiceIds: string[];
  /** 外れた困りごとの id */
  unitIds: string[];
  needs: string[];
}

export interface Summary {
  /** 結果の件数（分割したときは困りごとの件数） */
  total: number;
  /** 元の声の件数 */
  voices: number;
  /** 分割したときだけ。困りごとを数で並べたもの（声1件あたりの困りごとの数ごとの声の件数）と、区分ごとに「その区分を1つでも含む声」の件数 */
  byVoice?: { unitsPerVoice: Record<string, number>; containing: Record<Category, number> };
  byCategory: Record<Category, number>;
  byTopic: Record<string, Record<Category, number>>;
  requirementWalls: RequirementWall[];
  unmet: { voiceId: string; topic?: string; category: Category; need: string }[];
  topPrograms: { programId: string; programName: string; yes: number }[];
  /** 要件不明：内容は合う（yes / partial）のに要件を判定できなかった組を制度ごとに。deciding は判定が書いた「何が分かれば決まるか」 */
  undecided: { programId: string; programName: string; pairs: number; voices?: number; deciding: { text: string; count: number; voices?: number }[] }[];
  /** ③（制度を知らない・どこに聞けばよいか分からない）の内訳。confirmed は要件も満たすと言えるもの、undetermined は内容は合うが決め手の事実が書かれていないもの */
  awareness: { confirmed: number; undetermined: number };
  researched: number;
  refused: number;
}

const zero = () => Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;

export function summarize(results: VoiceResult[], ix: ProgramIndex, judgeTopK = 10): Summary {
  const byCategory = zero();
  const byTopic: Summary["byTopic"] = {};
  const walls = new Map<string, RequirementWall>();
  const yes = new Map<string, number>();
  const fitN = new Map<string, number>();
  const unmet: Summary["unmet"] = [];
  const undecided = new Map<string, Summary["undecided"][number]>();
  const awareness = { confirmed: 0, undetermined: 0 };
  // 元の声の数（1つの声が複数の困りごとに分かれても1と数える。少ない行を伏せる基準に使う）
  const voicesOf = new WeakMap<object, Set<string>>();
  const addVoice = (o: object, v: string) => { const set = voicesOf.get(o) ?? new Set<string>(); set.add(v); voicesOf.set(o, set); };
  for (const r of results) {
    const vid0 = r.voiceId ?? r.id;
    if (r.category === "③") awareness.confirmed++;
    else if (r.unaware && r.category === "該当（要件不明）") awareness.undetermined++;
    byCategory[r.category]++;
    (byTopic[r.topic ?? "（主題なし）"] ??= zero())[r.category]++;
    for (const j of r.judgments) {
      if (j.content_fit === "yes") yes.set(j.id, (yes.get(j.id) ?? 0) + 1);
      if (j.content_fit === "yes" || j.content_fit === "partial") fitN.set(j.id, (fitN.get(j.id) ?? 0) + 1);
      if ((j.content_fit === "yes" || j.content_fit === "partial") && j.eligibility === "unknown") {
        const u = undecided.get(j.id) ?? { programId: j.id, programName: ix.byId.get(j.id)?.name ?? j.id, pairs: 0, deciding: [] };
        u.pairs++;
        addVoice(u, vid0);
        for (const t of j.deciding ?? []) {
          let e = u.deciding.find((x) => x.text === t);
          if (e) e.count++;
          else u.deciding.push((e = { text: t, count: 1 }));
          addVoice(e, vid0);
        }
        undecided.set(j.id, u);
      }
      // 要件の壁：内容は合う（yes / partial）のに、要件で対象外
      if ((j.content_fit === "yes" || j.content_fit === "partial") && j.eligibility === "ng") {
        const w = walls.get(j.id) ?? { programId: j.id, programName: ix.byId.get(j.id)?.name ?? j.id, count: 0, pairs: 0, fitPairs: 0, requirements: [], voiceIds: [], unitIds: [], needs: [] };
        w.pairs++;
        w.unitIds.push(r.id);
        const vid = r.voiceId ?? r.id;
        if (!w.voiceIds.includes(vid)) { w.voiceIds.push(vid); w.count++; }
        if (r.needs) w.needs.push(r.needs);
        for (const t of j.failed_requirements) {
          let e = w.requirements.find((x) => x.text === t);
          if (e) e.count++;
          else w.requirements.push((e = { text: t, count: 1 }));
          addVoice(e, vid0);
        }
        walls.set(j.id, w);
      }
    }
    if (r.category.startsWith("①") && r.unmet_need) unmet.push({ voiceId: r.id, topic: r.topic, category: r.category, need: r.unmet_need });
  }
  const vids = new Map<string, VoiceResult[]>();
  for (const r of results) {
    const v = r.voiceId ?? r.id;
    vids.set(v, [...(vids.get(v) ?? []), r]);
  }
  const split = results.some((r) => r.voiceId && r.voiceId !== r.id);
  let byVoice: Summary["byVoice"];
  if (split) {
    const unitsPerVoice: Record<string, number> = {};
    const containing = zero();
    for (const rs of vids.values()) {
      const n = rs.filter((r) => r.unit).length;
      unitsPerVoice[String(n)] = (unitsPerVoice[String(n)] ?? 0) + 1;
      for (const c of new Set(rs.map((r) => r.category))) containing[c]++;
    }
    byVoice = { unitsPerVoice, containing };
  }
  const requirementWalls = [...walls.values()].sort((a, b) => b.count - a.count || b.pairs - a.pairs);
  for (const w of requirementWalls) w.fitPairs = fitN.get(w.programId) ?? 0;
  for (const w of requirementWalls) { for (const q of w.requirements) q.voices = voicesOf.get(q)?.size ?? 0; w.requirements.sort((a, b) => b.count - a.count); }
  for (const u of undecided.values()) { u.voices = voicesOf.get(u)?.size ?? 0; for (const d of u.deciding) d.voices = voicesOf.get(d)?.size ?? 0; }
  return {
    total: results.length,
    voices: vids.size,
    byVoice,
    byCategory,
    byTopic,
    requirementWalls,
    unmet,
    topPrograms: [...yes.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ programId: id, programName: ix.byId.get(id)?.name ?? id, yes: n })),
    undecided: [...undecided.values()].sort((a, b) => b.pairs - a.pairs).map((u) => ({ ...u, deciding: u.deciding.sort((a, b) => b.count - a.count) })),
    awareness,
    researched: results.filter((r) => r.searched > judgeTopK).length,
    refused: results.filter((r) => r.category === "判定不能").length,
  };
}

export function printSummary(s: Summary): string {
  const lines: string[] = [];
  if (s.byVoice) lines.push(`声 ${s.voices}件 → 困りごと（と、困りごとのなかった声）${s.total}件  声ごとの困りごとの数: ${Object.entries(s.byVoice.unitsPerVoice).sort((a, b) => +a[0] - +b[0]).map(([n, c]) => `${n}件=${c}`).join(" ")}`);
  lines.push(`${s.byVoice ? "結果" : "声"} ${s.total}件  判定不能 ${s.refused}件  候補を広げて判定し直した ${s.researched}件`);
  lines.push("\n区分");
  for (const c of CATEGORIES) if (s.byCategory[c]) lines.push(`  ${c.padEnd(14)} ${s.byCategory[c]}`);
  if (s.byVoice) {
    lines.push("\n区分を1つでも含む声");
    for (const c of CATEGORIES) if (s.byVoice.containing[c]) lines.push(`  ${c.padEnd(14)} ${s.byVoice.containing[c]}`);
  }
  lines.push("\n要件の壁（内容は合うのに要件で外れた声の数。組は 外れた組/内容が合った組）");
  for (const w of s.requirementWalls.slice(0, 15)) lines.push(`  声 ${String(w.count).padStart(3)}（組 ${w.pairs}/${w.fitPairs}）  ${w.programName}  … ${w.requirements.slice(0, 2).map((r) => r.text.slice(0, 40)).join(" / ")}`);
  lines.push(`\n① 中身のある制度が見つからなかった声: ${s.unmet.length}件`);
  return lines.join("\n");
}
