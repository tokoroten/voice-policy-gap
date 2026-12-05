// ③ 人が確かめた抜き取りから、全体の割合を推定する（層別の推定。抜き取りは check-sheet.ts の種類＝層ごと）。
// 判定やエージェントの正解をそのまま数えず、相談員の答えを基準にした割合と 95% 区間を出す。
//   判定の適合率   ：判定が「合う」とした組のうち、相談員も合うとした割合（層 1・3・4・6）
//   正解の適合率   ：エージェントの正解が「合う」とした組のうち、相談員も合うとした割合（層 2・6）
//   D の確からしさ ：D（エージェントでも合う制度なし）の組・困りごとのうち、相談員も合う制度なしとした割合（層 1・5）
// 層ごとの母数は、表の「抽出率」の列（n/N）から読む。区間は正規近似（有限母集団の補正つき）。件数が少ない層は区間が広い
// usage: npx tsx scripts/estimate.ts <記入した表.csv> [--json <書き出す先>]
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseCsv } from "./lib/csv.ts";

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: "string" } } });
const f = positionals[0];
if (!f) throw new Error("usage: estimate.ts <記入した表.csv> [--json out]");
const [head, ...rows] = parseCsv(readFileSync(f, "utf-8").replace(/^﻿/, ""));
const c = (p: string) => head!.findIndex((h) => h.startsWith(p));
const [cK, cR, cH] = [c("種類"), c("抽出率"), c("相談員：内容")];

type Stratum = { kind: string; N: number; n: number; yes: number; answered: number };
const S = new Map<string, Stratum>();
for (const r of rows) {
  const kind = r[cK]!;
  const [n, N] = (r[cR] ?? "").split("/").map(Number);
  const s = S.get(kind) ?? S.set(kind, { kind, N: N ?? 0, n: n ?? 0, yes: 0, answered: 0 }).get(kind)!;
  const h = (r[cH] ?? "").trim();
  if (!h || h === "分からない") continue;
  s.answered++;
  if (/^(合う|一部合う)/.test(h)) s.yes++;
}

/** 層をまとめた「相談員が合うとした割合」。p = Σ N_h p_h / Σ N_h、分散 = Σ (N_h/N)^2 (1 - n_h/N_h) p_h(1-p_h)/(n_h-1) */
function pooled(kinds: string[], invert = false) {
  const st = kinds.map((k) => [...S.values()].find((s) => s.kind.startsWith(k))).filter((s): s is Stratum => !!s && s.answered > 0);
  const N = st.reduce((a, s) => a + s.N, 0);
  if (!N) return undefined;
  let p = 0, v = 0;
  for (const s of st) {
    const ph = invert ? 1 - s.yes / s.answered : s.yes / s.answered;
    const w = s.N / N;
    p += w * ph;
    v += w * w * (1 - Math.min(1, s.answered / s.N)) * (ph * (1 - ph)) / Math.max(1, s.answered - 1);
  }
  const se = Math.sqrt(v);
  return { p, lo: Math.max(0, p - 1.96 * se), hi: Math.min(1, p + 1.96 * se), N, answered: st.reduce((a, s) => a + s.answered, 0), strata: st.map((s) => s.kind) };
}
const pct = (x?: { p: number; lo: number; hi: number; N: number; answered: number }) => (x ? `${(x.p * 100).toFixed(0)}%（${(x.lo * 100).toFixed(0)}〜${(x.hi * 100).toFixed(0)}）母数 ${x.N}組、答え ${x.answered}件` : "答えのある層がありません");

console.log("層（種類）｜母数 N｜抜き取り n｜答えた数｜相談員が「合う」とした割合");
for (const s of [...S.values()].sort((a, b) => a.kind.localeCompare(b.kind))) console.log(`  ${s.kind}｜${s.N}｜${s.n}｜${s.answered}｜${s.answered ? ((s.yes / s.answered) * 100).toFixed(0) + "%" : "-"}`);
const out = {
  judgePrecision: pooled(["1", "3", "4", "6"]),
  goldPrecision: pooled(["2", "6"]),
  dJudgeWrong: pooled(["1"], true),
  dConfirmed: pooled(["5"], true),
};
console.log(`\n判定の適合率（相談員の基準）: ${pct(out.judgePrecision)}`);
console.log(`エージェントの正解の適合率（相談員の基準）: ${pct(out.goldPrecision)}`);
console.log(`D なのに判定が合うとした組のうち、相談員も合わないとした割合: ${pct(out.dJudgeWrong)}`);
console.log(`D で判定も合う制度なしとした困りごとのうち、相談員も「無い」とした割合: ${pct(out.dConfirmed)}`);
console.log("（「一部合う」も合うに数える。「分からない」と未記入は除く。答えた数が少ない層は、区間をそのまま報告に添える）");
if (o.json) writeFileSync(o.json, JSON.stringify({ file: f, strata: [...S.values()], ...out }, null, 1), "utf-8");
