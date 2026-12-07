// レポートの材料：困りごとを「どの探し手で初めて届いたか」の層に分け、層ごとに、どの制度に届いたかを集計する（skill vpg-report）。
// 層（探し手の大小の順。前の層で届いたものは、後の層に数えない）：
//   1 単純マッチ      キーワード（BM25。分けた困りごとの文か、声そのまま）で、正解の制度が上位 k 件に入る
//   2 ベクトルマッチ  1 では届かず、素の埋め込み（困りごとの文か、声そのまま）で届く
//   3 言い換えマッチ  2 でも届かず、HyDE・逆HyDE・その統合（語彙の橋）で届く
//   4 エージェントマッチ 3 でも届かず、エージェントが Wiki を辿って見つけた（正解にはある）
//   5 抜け落ち        エージェントでも、中身のある制度が見つからない（話を聞く窓口だけ／何も無い）
// 入力：funnel.ts の出力（--funnel）。--d-clusters を足すと、抜け落ちのクラスタ（d-clusters.ts の出力）も載せる
// 出力：<out>/layers.json（集計と、困りごとごとの層。文は入れない）、<out>/layers.md（レポートに貼る表）
// 声の文（分割の文・文脈・引用・HyDE）は入れない。載せるのは制度の名前、件数、主題、正解づけが行政の言葉で書いた要るもの（40字未満）だけ。
// それでも声から作った集計なので、data/local の外に出すのは、声が少ないクラスタを伏せた layers.md だけにする（--min 未満のクラスタは伏せる）
// usage: npx tsx scripts/report-data.ts --funnel data/local/funnel/<名前>/funnel-k3.json [--d-clusters data/local/funnel/<名前>/d-clusters.json] [--out data/local/report/<名前>] [--min 3] [--top 8]
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadIndex } from "../src/programIndex.ts";
import type { VoiceResult } from "../src/types.ts";
import { summarize, type Summary } from "../src/aggregate.ts";
import { readJson, writeJson } from "../src/util.ts";
import { assertPrivateOut } from "../src/privateOut.ts";

const { values: o } = parseArgs({ options: { funnel: { type: "string" }, "d-clusters": { type: "string" }, out: { type: "string" }, min: { type: "string", default: "3" }, top: { type: "string", default: "8" } } });
if (!o.funnel) throw new Error("usage: report-data.ts --funnel <funnel の出力.json> [--d-clusters <d-clusters.json>] [--out <フォルダ>] [--min 3]");
if (o.out) assertPrivateOut(o.out, "--out", "--out data/local/report/<名前>");
const MIN = Number(o.min), TOP = Number(o.top);
type Row = { id: string; voice: string; stage: string; gold: string[]; reach: Record<string, boolean>; need?: string; ng: string[]; judged: string[] };
const fn = readJson<{ k: number; run: string; gold: string[]; index: string; rows: Row[] }>(o.funnel);
const ix = loadIndex(fn.index);
const nameOf = (id: string) => ix.byId.get(id)?.name ?? id;
const results = existsSync(join(fn.run, "results.json")) ? new Map(readJson<VoiceResult[]>(join(fn.run, "results.json")).map((r) => [r.id, r])) : new Map<string, VoiceResult>();
// 要件の壁と ③ は、ふるいと同じ困りごと（正解のあるもの）だけで集計し直す（実行の summary.json は、実行の全部の困りごとの集計で、分母が違う）
const relIds = new Set(fn.rows.filter((r) => r.stage !== "除外").map((r) => r.id));
const runCfg = existsSync(join(fn.run, "run.json")) ? readJson<{ config?: { settings?: { search?: { judgeTopK?: number } } } }>(join(fn.run, "run.json")) : {};
const summary: Partial<Summary> = results.size ? summarize([...results.values()].filter((r) => relIds.has(r.id)), ix, runCfg.config?.settings?.search?.judgeTopK ?? 20) : {};
const out = o.out ?? join("data/local/report", fn.run.replace(/[\\/]+$/, "").split(/[\\/]/).pop()!);
mkdirSync(out, { recursive: true });

const LAYERS = [
  { key: "simple", label: "単純マッチ", searchers: ["キーワード（BM25）", "声そのまま（BM25）"], note: "キーワードの一致（BM25）で届いた。言葉が制度の文書とそのまま重なる困りごと" },
  { key: "vector", label: "ベクトルマッチ", searchers: ["素の埋め込み", "声そのまま（埋め込み）"], note: "キーワードでは届かず、意味の近さ（素の埋め込み）で届いた" },
  { key: "paraphrase", label: "言い換えマッチ（HyDE・逆HyDE）", searchers: ["逆HyDE", "HyDE", "橋（HyDE＋逆HyDE＋本文）"], note: "素の検索では届かず、言い換え（声→行政の言葉の HyDE、制度→相談の言葉の逆HyDE）で届いた。言語的なズレ" },
  { key: "agent", label: "エージェントマッチ", searchers: [] as string[], note: "言い換えの検索でも上位に入らず、エージェントが Wiki を辿って見つけた。細かい条件や、つながりを辿らないと分からない制度" },
  { key: "missing", label: "抜け落ち", searchers: [] as string[], note: "エージェントでも、中身のある制度が見つからなかった（話を聞く窓口だけ／何も無い）。内容的なズレの候補（まず Wiki に無いだけかを台帳で調べる）" },
] as const;
type LayerKey = (typeof LAYERS)[number]["key"];
const rel = fn.rows.filter((r) => r.stage !== "除外");
const layerOf = (r: Row): LayerKey => {
  if (!r.gold.length) return "missing";
  for (const l of LAYERS.slice(0, 3)) if (l.searchers.some((s) => r.reach[s])) return l.key;
  return "agent";
};
// どの制度に届いたか：その層の探し手で上位に入った正解の制度（エージェントの層は、正解の制度すべて）
const reachedPrograms = (r: Row, k: LayerKey): string[] => (k === "agent" ? r.gold : r.gold);
const topicOf = (r: Row) => results.get(r.id)?.topic ?? "（主題なし）";

const per = rel.map((r) => ({ id: r.id, voice: r.voice, layer: layerOf(r), programs: reachedPrograms(r, layerOf(r)), topic: topicOf(r), stage: r.stage, need: r.need, ng: r.ng }));
const layers = LAYERS.map((l) => {
  const rs = per.filter((p) => p.layer === l.key);
  const progCount = new Map<string, { units: number; voices: Set<string> }>();
  for (const p of rs) for (const pid of new Set(p.programs)) { const e = progCount.get(pid) ?? progCount.set(pid, { units: 0, voices: new Set() }).get(pid)!; e.units++; e.voices.add(p.voice); }
  const topics = new Map<string, number>();
  for (const p of rs) topics.set(p.topic, (topics.get(p.topic) ?? 0) + 1);
  return {
    key: l.key, label: l.label, note: l.note,
    units: rs.length, voices: new Set(rs.map((p) => p.voice)).size, share: rel.length ? rs.length / rel.length : 0,
    programs: [...progCount].map(([pid, e]) => ({ program: pid, name: nameOf(pid), units: e.units, voices: e.voices.size })).sort((a, b) => b.units - a.units || a.name.localeCompare(b.name)),
    topics: [...topics].map(([topic, n]) => ({ topic, units: n })).sort((a, b) => b.units - a.units),
    ...(l.key === "missing" ? { listenOnly: rs.filter((p) => p.stage === "D聞く窓口のみ").length, none: rs.filter((p) => p.stage === "D無し").length } : {}),
  };
});
// 累積（その層までのどれかで届いた割合）。探し手の大小の主な数字
let acc = 0;
const cumulative = layers.slice(0, 4).map((l) => ({ label: l.label, reached: (acc += l.units), share: rel.length ? acc / rel.length : 0 }));

// 抜け落ちのクラスタ（d-clusters）。声が --min 未満のクラスタは、要るものを伏せる
type Cl = { size: number; voices: number; rep: string; needs: string[]; share: { est: number; lo: number; hi: number }; near: string[]; hidden: boolean };
const dcj = o["d-clusters"] && existsSync(o["d-clusters"]) ? readJson<{ sim: number; clusters: Cl[] }>(o["d-clusters"]) : undefined;
const dc = dcj?.clusters;
const clusters = (dc ?? []).map((c) => ({ voices: c.voices, units: c.size, need: c.voices >= MIN ? c.rep : "（声が少ないので伏せる）", needs: c.voices >= MIN ? c.needs.slice(0, 5) : [], share: c.share, near: c.near.slice(0, 3), hidden: c.voices < MIN }));
// 要件の壁（判定の実行から）。外れた要件の文は制度の原文の引用なので、載せてよい
const walls = (summary.requirementWalls ?? []).map((w) => ({ program: w.programId, name: w.programName, voices: w.count, pairs: w.pairs, fitPairs: w.fitPairs, requirements: w.requirements.map((r) => r.text) }));
const awareness = summary.awareness ?? { confirmed: 0, undetermined: 0 };

const data = { k: fn.k, run: fn.run, gold: fn.gold, units: rel.length, voices: new Set(rel.map((p) => p.voice)).size, excluded: fn.rows.length - rel.length, layers, cumulative, clusters, clusterSim: dcj?.sim, requirementWalls: walls, awareness, byCategory: summary.byCategory ?? {}, byCategoryScope: "正解のある困りごと（ふるいと同じ分母。対象外（私的な悩み）など、正解の無いものは入らない）。実行の全部の困りごとの区分は runs/<名前>/summary.json", minVoices: MIN, rows: per.map(({ id, layer, programs, stage }) => ({ id, layer, programs, stage })) };
writeJson(join(out, "layers.json"), data);

// レポートに貼る表（声の文は入れない）
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const md: string[] = [
  `# 層ごとの集計（上位 ${fn.k}件で届いたか。制度の対象の困りごと ${rel.length}件、声 ${data.voices}件）`, "",
  "| 層 | 困りごと | 割合 | 累積 | 主な制度（困りごとの数） |", "|---|---|---|---|---|",
  ...layers.map((l, i) => `| ${l.label} | ${l.units} | ${pct(l.share)} | ${i < 4 ? pct(cumulative[i]!.share) : "－"} | ${l.programs.slice(0, 4).map((p) => `${p.name}（${p.units}）`).join("、") || "－"} |`), "",
];
for (const l of layers) {
  md.push(`## ${l.label}：${l.units}件（${pct(l.share)}）`, "", l.note, "");
  if (l.key === "missing") md.push(`- 話を聞く窓口だけ ${(l as { listenOnly?: number }).listenOnly ?? 0}件、何も無い ${(l as { none?: number }).none ?? 0}件`, "");
  if (l.programs.length) md.push("| 制度 | 困りごと | 声 |", "|---|---|---|", ...l.programs.slice(0, TOP).map((p) => `| ${p.name} | ${p.units} | ${p.voices} |`), ...(l.programs.length > TOP ? [`| ほか ${l.programs.length - TOP}制度 | | |`] : []), "");
  if (l.topics.length) md.push(`主題：${l.topics.map((t) => `${t.topic} ${t.units}`).join("、")}`, "");
}
if (clusters.length) {
  const shown = clusters.filter((c) => !c.hidden), hid = clusters.filter((c) => c.hidden);
  md.push(`## 抜け落ちのクラスタ（要るもの。似ている度合い ${dcj?.sim ?? "?"} でまとめた。声 ${MIN}件未満のクラスタは伏せる）`, "", "| 要るもの（代表。行政の言葉） | 声 | 困りごと | 割合（95% 区間） | クラスタの中の要るもの（例） | Wiki で近い制度（あるとは限らない） |", "|---|---|---|---|---|---|",
    ...shown.map((c) => `| ${c.need} | ${c.voices} | ${c.units} | ${pct(c.share.est)}（${pct(c.share.lo)}〜${pct(c.share.hi)}） | ${c.needs.filter((n) => n !== c.need).slice(0, 3).join(" / ")} | ${c.near.map((n) => n.replace(/（[0-9.]+）$/, "")).map(nameOf).join("、")} |`),
    ...(hid.length ? [`| 声が少ないクラスタ ${hid.length}個（伏せる） | ${hid.reduce((a, c) => a + c.voices, 0)} | ${hid.reduce((a, c) => a + c.units, 0)} | | | |`] : []), "");
}
if (walls.length) md.push("## 要件の壁（内容は合うのに、要件で外れた制度）", "", "| 制度 | 声 | 外れた組 / 内容が合った組 | 外れた要件（原文の引用） |", "|---|---|---|---|", ...walls.slice(0, TOP).map((w) => `| ${w.name} | ${w.voices} | ${w.pairs} / ${w.fitPairs} | ${w.requirements.slice(0, 2).map((t) => t.slice(0, 60)).join(" / ")} |`), "");
if (awareness.confirmed || awareness.undetermined) md.push("## 制度はあるのに知られていない（③）", "", `- 対象と言い切れる ${awareness.confirmed}件、内容は合うが要件を決める事実が書かれていない ${awareness.undetermined}件（判定の実行から）`, "");
writeFileSync(join(out, "layers.md"), md.join("\n"), "utf-8");
console.log(`層ごとの集計: ${join(out, "layers.md")}（と layers.json）`);
for (const l of layers) console.log(`  ${l.label.padEnd(18, "　")} ${String(l.units).padStart(4)}件  ${pct(l.share)}`);
