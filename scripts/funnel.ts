// 困りごとごとの「ふるい」。① 届く（検索の候補に入るか）と ② 選ぶ（判定が合うと選ぶか）を分けて数える。③ 正しいか（人の確認）は scripts/check-sheet.ts
//（docs/research-design.md 4.1、agent/guide/procedures.md 4.2）。
// 同じ一つの正解（エージェントが Wiki を辿って付けた、当たるべき制度）に、強さの違う探し手を当てる。
//   A：素の検索で届く（キーワード検索 BM25 か、声と制度の本文の埋め込みの、どちらかで上位 k 件に入る。素の側に有利に数える）
//   B：素では届かず、HyDE・逆HyDE をかけた検索で届く（言語的なズレ。橋で越えられる）
//   C：橋をかけても届かず、エージェントなら届く（深い探索が要る）
//   D：エージェントでも合う制度が無い（話を聞く窓口だけ／何も無い）→ 台帳で調べる（内容的なズレの候補）
// LLM は使わない（埋め込みは手元。HyDE は実行の結果から）。割合には、声の単位のブートストラップで 95% 区間を付ける。
//
// usage: npx tsx scripts/funnel.ts --run <analyze の出力> --gold "data/local/funnel/<名前>/gold-*.json" [--k 3] [--out data/local/funnel/<名前>/funnel-k3.json]
//          [--config <設定（既定は run.json の設定）>] [--vectors <Wiki のベクトル（既定は run.json の Wiki の版から探す）>] [--no-wiki-vectors]
//          [--voices <声のファイル（既定は run.json の場所。声を voice_processed/ に移したあとは指定する）>] [--encoding shift_jis] [--id-col id] [--text-col text]（読み方は既定で run.json の記録）
// 探し手の材料（Wiki のベクトル、声のファイル）が見つからないときは止める（黙って 0% と出さない）。Wiki の探し手を使わないときは --no-wiki-vectors
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.ts";
import { Embedder } from "../src/embed.ts";
import { embedHyde, type HydeDoc } from "../src/hyde.ts";
import { loadVoices, programText } from "../src/ingest.ts";
import { loadIndex } from "../src/programIndex.ts";
import { ROUTES } from "../src/search.ts";
import { unitText } from "../src/split.ts";
import type { VoiceResult } from "../src/types.ts";
import { readJson, writeJson } from "../src/util.ts";
import { assertPrivateOut } from "../src/privateOut.ts";
import { findVectors, searchVectors } from "../agent/tools/wiki-vectors.ts";
import { goldDir, loadGold } from "./lib/gold.ts";

const { values: o } = parseArgs({ options: { run: { type: "string" }, gold: { type: "string" }, k: { type: "string", default: "3" }, config: { type: "string" }, voices: { type: "string" }, encoding: { type: "string" }, "id-col": { type: "string" }, "text-col": { type: "string" }, "no-wiki-vectors": { type: "boolean" }, out: { type: "string" }, boot: { type: "string", default: "2000" }, vectors: { type: "string" } } });
if (!o.run || !o.gold) throw new Error("usage: funnel.ts --run <dir> --gold <file or glob>");
// 既定は正解と同じ回のフォルダ
o.out ??= `${goldDir(o.gold)}/funnel-k${o.k}.json`;
assertPrivateOut(o.out!, "--out", "--out data/local/funnel/<案件>/<実行>/funnel.json");
const K = Number(o.k);
if (existsSync(".env")) process.loadEnvFile(".env");
type RunJson = { config?: { path?: string }; index: { dir: string; wiki?: { dir: string; snapshot?: string } }; voices?: { file?: string; read?: { encoding?: string; columns?: { id?: string; text?: string } } } };
const runJson = readJson<RunJson>(join(o.run, "run.json"));
// 埋め込みは実行と同じ設定で計算する（既定は run.json に残った設定）
const config = loadConfig(o.config ?? runJson.config?.path ?? "vpg.config.json");
const ix = loadIndex(runJson.index.dir);
const { files: goldFiles, gold } = loadGold(o.gold);
const known = new Set(ix.programs.map((p) => p.id));
const badIds = [...gold.values()].flatMap((g) => g.fits.map((f) => f.program)).filter((p) => !known.has(p));
if (badIds.length) console.log(`注意: 索引に無い制度の id が正解にあります（無視）: ${[...new Set(badIds)].join(", ")}`);
const units = readJson<VoiceResult[]>(join(o.run, "results.json")).filter((r) => r.unit && gold.has(r.id));
console.log(`正解 ${gold.size}件（ファイル ${goldFiles.length}）、索引と結果に見つかった困りごと ${units.length}件、制度 ${ix.programs.length}件、k=${K}`);

// ---- 探し手 ----
const { docs, vecs, dim } = ix.index;
const pids = ix.programs.map((p) => p.id);
const grams = (s: string) => { const t = s.replace(/\s+/g, ""); const g: string[] = []; for (let i = 0; i < t.length - 1; i++) g.push(t.slice(i, i + 2)); return g; };
const pdocs = ix.programs.map((p) => grams(programText(p, 2000) + p.requirements.map((r) => r.raw_text).join("")));
const df = new Map<string, number>();
for (const d of pdocs) for (const g of new Set(d)) df.set(g, (df.get(g) ?? 0) + 1);
const avgdl = pdocs.reduce((s, d) => s + d.length, 0) / pdocs.length;
const tf = pdocs.map((d) => { const m = new Map<string, number>(); for (const g of d) m.set(g, (m.get(g) ?? 0) + 1); return m; });
const bm25 = (q: string) => { const qs = new Set(grams(q)); const out = new Map<string, number>(); pdocs.forEach((d, i) => { let s = 0; for (const g of qs) { const f = tf[i]!.get(g); if (!f) continue; const idf = Math.log(1 + (pdocs.length - df.get(g)! + 0.5) / (df.get(g)! + 0.5)); s += idf * ((f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (d.length / avgdl)))); } out.set(pids[i]!, s); }); return out; };
const dot = (q: Float32Array, i: number) => { let s = 0; const off = i * dim; for (let j = 0; j < dim; j++) s += vecs[off + j]! * q[j]!; return s; };
const scores = (qs: Float32Array[], kinds: readonly string[]) => { const best = new Map<string, number>(); for (const q of qs) for (let i = 0; i < docs.length; i++) { if (!kinds.includes(docs[i]!.kind)) continue; const s = dot(q, i); if (s > (best.get(docs[i]!.pid) ?? -Infinity)) best.set(docs[i]!.pid, s); } return best; };
const order = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
const fuse = (ranks: Record<string, string[]>, w: Record<string, number>) => { const s = new Map<string, number>(); for (const [r, ws] of Object.entries(w)) if (ws) (ranks[r] ?? []).forEach((pid, i) => s.set(pid, (s.get(pid) ?? 0) + ws / (60 + i + 1))); return order(s); };

const embedder = new Embedder(config);
const items = units.map((r) => ({ id: r.id, text: unitText(r.unit!), embedText: [r.unit!.text, r.unit!.context].filter(Boolean).join("\n") }));
const qv = await embedder.embed(items.map((x) => x.embedText), "voice", "問い合わせ");
// 分ける前の声そのもの（下ごしらえなし）。分割は LLM が長い声を1〜3文に縮めるので、それ自体が少し橋になる。その分を見るための、いちばん厳しい素
const voicesFile = o.voices ?? runJson.voices?.file;
if (!voicesFile || !existsSync(voicesFile)) throw new Error(`声のファイルが見つかりません: ${voicesFile ?? "（run.json に記録なし）"}\n  声を voice_processed/ などに移したときは --voices <声のファイル> で指定してください（「声そのまま」の探し手と、探し手の大小に要る）`);
// 声のファイルは analyze と同じ読み方で読む（jsonl・json・csv・tsv。文字コードと列名は run.json の記録。記録の無い古い実行は --encoding・--id-col・--text-col で指定）
const rd = runJson.voices?.read;
const rawVoices = new Map(loadVoices(voicesFile, { sensitivity: "confidential", publishable: false, encoding: o.encoding ?? rd?.encoding, columns: { id: o["id-col"] ?? rd?.columns?.id, text: o["text-col"] ?? rd?.columns?.text } }).voices.map((v) => [v.id, v.text]));
const rawIds = [...new Set(units.map((r) => r.voiceId ?? r.id.split("#")[0]!))].filter((id) => rawVoices.has(id));
const rawVec = new Map(rawIds.map((id, i) => [id, i]));
const rv = rawIds.length ? await embedder.embed(rawIds.map((id) => rawVoices.get(id)!), "voice", "声そのまま") : [];
if (!rawIds.length) throw new Error(`声のファイル（${voicesFile}）に、この実行の声の id がありません。別の声のファイルではないか確かめてください`);
if (rawIds.length < new Set(units.map((r) => r.voiceId ?? r.id.split("#")[0]!)).size) throw new Error(`声のファイル（${voicesFile}）に、この実行の声の一部しかありません（${rawIds.length}件）。実行に使ったファイルを指定してください`);
// HyDE は、実行の結果に残っているものを使う（LLM は呼ばない）。分割で制度の対象外とされた困りごとには HyDE が無い（本番と同じ）
const h = new Map(units.map((r) => [r.id, (r.hyde ?? null) as HydeDoc[] | null]));
const hv = await embedHyde(h, (t) => embedder.embed(t, "hyde", "HyDE"));
const w = config.search.weights ?? { program: 1, rhyde: 1, hyde: 1 };
// Wiki のチャンクのベクトル（agent/tools/wiki-embed.ts で作ったもの）。単位だけ＝素、単位＋話し言葉の例＝エージェントが書いた逆HyDE の橋
// 見つからなければ止める（実行と同じ Wiki の版から作ったものを探す）。--no-wiki-vectors のときだけ、Wiki の探し手の行を出さない
const found = o["no-wiki-vectors"] ? undefined : findVectors({ dir: o.vectors, wiki: runJson.index.wiki?.dir });
const wv = found?.v;
if (wv && wv.meta.model !== config.embedding.model) throw new Error(`Wiki のベクトルのモデル（${wv.meta.model}）が、設定の埋め込み（${config.embedding.model}）と違います`);
if (found) console.log(`Wiki のベクトル: ${found.dir}（チャンクの版 ${wv!.meta.wikiHash}）${found.note ? `\n注意: ${found.note}` : ""}`);
else console.log("Wiki の探し手は使いません（--no-wiki-vectors）");
const ALL_SEARCHERS = ["声そのまま（BM25）", "声そのまま（埋め込み）", "キーワード（BM25）", "素の埋め込み", "逆HyDE", "HyDE", "橋（HyDE＋逆HyDE＋本文）", "Wiki 単位（素）", "Wiki 単位＋相談の例"] as const;
const SEARCHERS = ALL_SEARCHERS.filter((s) => wv || !s.startsWith("Wiki"));
const ranked = items.map((it, i) => {
  const r: Record<string, string[]> = {
    program: order(scores([qv[i]!], ROUTES.program.kinds)),
    rhyde: order(scores([qv[i]!], ROUTES.rhyde.kinds)),
    hyde: hv.get(it.id)?.length ? order(scores(hv.get(it.id)!, ROUTES.hyde.kinds)) : [],
    bm25: order(bm25(it.text)),
  };
  const vid = units[i]!.voiceId ?? it.id.split("#")[0]!;
  const ri = rawVec.get(vid);
  return { id: it.id, top: { "声そのまま（BM25）": ri === undefined ? [] : order(bm25(rawVoices.get(vid)!)), "声そのまま（埋め込み）": ri === undefined ? [] : order(scores([rv[ri]!], ROUTES.program.kinds)), "キーワード（BM25）": r.bm25!, 素の埋め込み: r.program!, 逆HyDE: r.rhyde!, HyDE: r.hyde!, "橋（HyDE＋逆HyDE＋本文）": fuse(r, { program: w.program ?? 1, rhyde: w.rhyde ?? 1, hyde: w.hyde ?? 1 }),
    "Wiki 単位（素）": wv ? searchVectors(wv, qv[i]!, { kinds: ["unit"], k: 200 }).map((x) => x.program) : [],
    "Wiki 単位＋相談の例": wv ? searchVectors(wv, qv[i]!, { kinds: ["unit", "example"], k: 200 }).map((x) => x.program) : [] } as Record<(typeof ALL_SEARCHERS)[number], string[]> };
});

// ---- ふるい ----
type Row = { id: string; voice: string; stage: "除外" | "A" | "B" | "C" | "D聞く窓口のみ" | "D無し"; gold: string[]; reach: Record<string, boolean>; need?: string; ng: string[]; judged: string[]; judgedYes: string[]; candidates: string[]; selected: boolean; pairs: { tp: number; fp: number; fn: number; fnInCand: number } };
const FIT = (c: string) => c === "yes" || c === "partial";
const rows: Row[] = ranked.map((q, qi) => {
  const g = gold.get(q.id)!;
  const specific = g.fits.filter((f) => (f.content_fit === "yes" || f.content_fit === "partial") && known.has(f.program));
  const goldSet = [...new Set(specific.map((f) => f.program))];
  const reach = Object.fromEntries(SEARCHERS.map((s) => [s, goldSet.some((p) => q.top[s].slice(0, K).includes(p))]));
  const raw = reach["キーワード（BM25）"] || reach["素の埋め込み"];
  const stage: Row["stage"] = !g.policy_relevant ? "除外" : !goldSet.length ? (g.fits.some((f) => f.content_fit === "listen_only") ? "D聞く窓口のみ" : "D無し") : raw ? "A" : reach["橋（HyDE＋逆HyDE＋本文）"] ? "B" : "C";
  const ng = specific.filter((f) => f.eligibility === "ng").map((f) => `${f.program}${f.failed ? `（${f.failed}）` : ""}`);
  // ② 選ぶ：実行の判定（測定の層）が、候補の中から正解の制度を「合う」と選んだか
  const res = units[qi]!;
  const judged = [...new Set(res.judgments.filter((j) => FIT(j.content_fit)).map((j) => j.id))];
  const judgedYes = [...new Set(res.judgments.filter((j) => j.content_fit === "yes").map((j) => j.id))];
  const candidates = [...new Set(res.candidates.map((c) => c.pid))];
  const fn = goldSet.filter((x) => !judged.includes(x));
  const pairs = { tp: goldSet.filter((x) => judged.includes(x)).length, fp: g.policy_relevant ? judged.filter((x) => !goldSet.includes(x)).length : 0, fn: fn.length, fnInCand: fn.filter((x) => candidates.includes(x)).length };
  return { id: q.id, voice: q.id.split("#")[0]!, stage, gold: goldSet, reach, need: g.need_if_none || undefined, ng, judged, judgedYes, candidates, selected: goldSet.some((x) => judged.includes(x)), pairs };
});

// 声の単位のブートストラップ
const voices = [...new Set(rows.map((r) => r.voice))];
const byVoice = new Map(voices.map((v) => [v, rows.filter((r) => r.voice === v)]));
let seed = 20261127;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const ci = (f: (rs: Row[]) => number) => {
  const est = f(rows);
  const bs: number[] = [];
  for (let b = 0; b < Number(o.boot); b++) { const rs: Row[] = []; for (let i = 0; i < voices.length; i++) rs.push(...byVoice.get(voices[Math.floor(rand() * voices.length)]!)!); bs.push(f(rs)); }
  bs.sort((a, b) => a - b);
  return { est, lo: bs[Math.floor(bs.length * 0.025)]!, hi: bs[Math.floor(bs.length * 0.975)]! };
};
const pct = (x: { est: number; lo: number; hi: number }) => `${(x.est * 100).toFixed(1)}%（${(x.lo * 100).toFixed(1)}〜${(x.hi * 100).toFixed(1)}）`;
const rel = (rs: Row[]) => rs.filter((r) => r.stage !== "除外");
const withGold = (rs: Row[]) => rs.filter((r) => r.gold.length);
const share = (st: Row["stage"]) => (rs: Row[]) => { const d = rel(rs); return d.length ? d.filter((r) => r.stage === st).length / d.length : 0; };

console.log(`\n■ ふるい（制度の対象になる困りごと ${rel(rows).length}件、声 ${new Set(rel(rows).map((r) => r.voice)).size}件。除外＝私的な悩み ${rows.length - rel(rows).length}件）`);
const stages: Row["stage"][] = ["A", "B", "C", "D聞く窓口のみ", "D無し"];
const label: Record<string, string> = { A: "A 素の検索で届く", B: "B 橋（HyDE・逆HyDE）で届く", C: "C エージェントなら届く", D聞く窓口のみ: "D 話を聞く窓口だけ", D無し: "D 何も無い" };
for (const s of stages) console.log(`  ${label[s]!.padEnd(24, "　")} ${String(rel(rows).filter((r) => r.stage === s).length).padStart(4)}件  ${pct(ci(share(s)))}`);

console.log(`\n■ 合う制度がある困りごと ${withGold(rows).length}件で、正解が上位 ${K}件に入った割合（探し手ごと）`);
const reachOf = (s: string) => (rs: Row[]) => { const d = withGold(rs); return d.length ? d.filter((r) => r.reach[s]).length / d.length : 0; };
for (const s of SEARCHERS) console.log(`  ${s.padEnd(22, "　")} ${pct(ci(reachOf(s)))}`);
if (wv) console.log(`  （参考）素に Wiki 単位も足す${"　".repeat(8)} ${pct(ci((rs) => { const d = withGold(rs); return d.length ? d.filter((r) => r.reach["キーワード（BM25）"] || r.reach["素の埋め込み"] || r.reach["Wiki 単位（素）"]).length / d.length : 0; }))}`);
console.log(`  （参考）声そのまま（BM25 か埋め込み）${"　".repeat(4)} ${pct(ci((rs) => { const d = withGold(rs); return d.length ? d.filter((r) => r.reach["声そのまま（BM25）"] || r.reach["声そのまま（埋め込み）"]).length / d.length : 0; }))}`);
console.log(`  素（キーワードか埋め込み）${"　".repeat(10)} ${pct(ci((rs) => { const d = withGold(rs); return d.length ? d.filter((r) => r.reach["キーワード（BM25）"] || r.reach["素の埋め込み"]).length / d.length : 0; }))}`);

// ---- ② 選ぶ ----
console.log(`
■ ② 選ぶ：判定（${o.run}）が正解の制度を「合う」（yes か partial）と選んだ割合。① 届いたかとは別`);
for (const s of ["A", "B", "C"] as const) console.log(`  ${label[s]!.padEnd(24, "　")} ${pct(ci((rs) => { const d = rel(rs).filter((r) => r.stage === s); return d.length ? d.filter((r) => r.selected).length / d.length : 0; }))}（${rel(rows).filter((r) => r.stage === s).length}件）`);
console.log(`  合う制度がある困りごと全体${"　".repeat(9)} ${pct(ci((rs) => { const d = withGold(rel(rs)); return d.length ? d.filter((r) => r.selected).length / d.length : 0; }))}`);
const sum = (f: (r: Row) => number) => rel(rows).reduce((a, r) => a + f(r), 0);
const tp = sum((r) => r.pairs.tp), fp = sum((r) => r.pairs.fp), fn = sum((r) => r.pairs.fn), fnc = sum((r) => r.pairs.fnInCand);
console.log(`  組（困りごと×制度）：一致 ${tp}、判定だけ ${fp}、正解だけ ${fn}（うち候補には入っていた ${fnc}）。正解に対する適合率 ${((tp / (tp + fp)) * 100).toFixed(0)}%、再現率 ${((tp / (tp + fn)) * 100).toFixed(0)}%`);
console.log(`  D なのに判定が「合う」を付けた困りごと: ${rel(rows).filter((r) => r.stage.startsWith("D") && r.judged.length).length}件（どちらが正しいかは ③ 人が確かめる）`);
console.log("  注意：正解はエージェントが付けた仮のもの。食い違いは、判定の誤りとも、正解の誤りともいえる（③ で決める）");

// ---- 探し手の大小（レポートの主な図）：隣り合う探し手の差と、声の単位のブートストラップの 95% 区間 ----
// 大小の表の「キーワード」「ベクトル」は、分ける前の声そのまま（いちばん素の状態）に当てた値。分けた困りごとの文の素の検索は、上の表の「キーワード（BM25）」「素の埋め込み」
const LADDER = [["声そのまま（BM25）", "キーワード（声そのまま）"], ["声そのまま（埋め込み）", "ベクトル（声そのまま）"], ["逆HyDE", "逆HyDE"], ["HyDE", "HyDE"], ["橋（HyDE＋逆HyDE＋本文）", "語彙の橋（統合）"]] as const;
console.log(`
■ 探し手の大小（合う制度がある困りごと ${withGold(rows).length}件、上位 ${K}件）`);
// 並びは探し手の順（素 → 工夫）。数が大きい順とは限らない（HyDE が橋より高いこともある）ので「<」でつながない
console.log("  " + LADDER.map(([s, n]) => `${n} ${(reachOf(s)(rows) * 100).toFixed(0)}%`).join("  →  ") + "　（探し手の順。大きい順ではない）");
const ladder: Record<string, string | number>[] = LADDER.map(([s, n]) => { const c = ci(reachOf(s)); return { k: K, step: n, searcher: s, n: withGold(rows).length, rate: +c.est.toFixed(4), lo: +c.lo.toFixed(4), hi: +c.hi.toFixed(4) }; });
for (let i = 1; i < LADDER.length; i++) {
  const [a, na] = LADDER[i - 1]!, [b, nb] = LADDER[i]!;
  const c = ci((rs) => reachOf(b)(rs) - reachOf(a)(rs));
  const g = withGold(rows);
  const up = g.filter((r) => r.reach[b] && !r.reach[a]).length, dn = g.filter((r) => r.reach[a] && !r.reach[b]).length;
  console.log(`  ${na} → ${nb}: ${c.est >= 0 ? "+" : ""}${(c.est * 100).toFixed(1)}点（${(c.lo * 100).toFixed(1)}〜${(c.hi * 100).toFixed(1)}）。新たに届く ${up}、届かなくなる ${dn}${c.lo <= 0 && c.hi >= 0 ? "　※差があるとは言えない" : ""}`);
  Object.assign(ladder[i]!, { diff: +c.est.toFixed(4), diff_lo: +c.lo.toFixed(4), diff_hi: +c.hi.toFixed(4), gained: up, lost: dn });
}
// 集計だけの CSV（声は入らない。図表に使う）
const ladderCsv = o.out!.replace(/\.json$/, "") + ".ladder.csv";
const cols = ["k", "step", "searcher", "n", "rate", "lo", "hi", "diff", "diff_lo", "diff_hi", "gained", "lost"];
writeFileSync(ladderCsv, "\uFEFF" + [cols.join(","), ...ladder.map((r) => cols.map((c) => r[c] ?? "").join(","))].join("\r\n") + "\r\n", "utf-8");
console.log(`  図表用の集計: ${ladderCsv}`);

const ngRows = rel(rows).filter((r) => r.ng.length);
console.log(`\n■ 合う制度はあるが要件で外れる（正解に ng がある）困りごと: ${ngRows.length}件`);
const dRows = rel(rows).filter((r) => r.stage.startsWith("D"));
console.log(`\n■ D（エージェントでも合う制度が無い）${dRows.length}件の、要るもの（行政の言葉の要約）`);
for (const r of dRows) console.log(`  - ${r.id}｜${r.stage}｜${r.need ?? "（なし）"}`);
writeJson(o.out!, { k: K, run: o.run, gold: goldFiles, index: ix.dir, rows });
console.log(`\n書き出しました: ${o.out}`);
