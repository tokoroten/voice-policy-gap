// ③ 相談員2人の答えの一致の度合い（Cohen の κ）。同じ確かめる表（check-sheet.ts が作る）を2人が別々に記入したものを比べる。
// 一致が低い項目は、基準（prompts/fit_criteria.md）を相談員と話し合って直してから、もう一度付ける。
// 表には声から作った文が入る。data/local/ の外に出さない
// usage: npx tsx scripts/kappa.ts <相談員 A の表.csv> <相談員 B の表.csv> [--show]   （--show で食い違った行の番号と答えを出す）
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseCsv } from "./lib/csv.ts";

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { show: { type: "boolean" } } });
const [fa, fb] = positionals;
if (!fa || !fb) throw new Error("usage: kappa.ts <A.csv> <B.csv> [--show]");

type Sheet = { head: string[]; rows: Map<string, string[]> };
function load(f: string): Sheet {
  const [head, ...rows] = parseCsv(readFileSync(f, "utf-8").replace(/^﻿/, ""));
  const key = (r: string[]) => `${r[head!.indexOf("困りごとの id")]}|${r[head!.indexOf("制度の id")]}`;
  return { head: head!, rows: new Map(rows.map((r) => [key(r), r])) };
}
const A = load(fa), B = load(fb);
const col = (s: Sheet, prefix: string) => s.head.findIndex((h) => h.startsWith(prefix));
const norm = (x: string | undefined) => (x ?? "").trim().replace(/\s+/g, "");

function kappa(pairs: [string, string][]) {
  const cats = [...new Set(pairs.flat())];
  const n = pairs.length;
  if (!n) return { n, po: NaN, pe: NaN, k: NaN };
  const po = pairs.filter(([a, b]) => a === b).length / n;
  const pe = cats.reduce((s, c) => s + (pairs.filter(([a]) => a === c).length / n) * (pairs.filter(([, b]) => b === c).length / n), 0);
  return { n, po, pe, k: pe === 1 ? 1 : (po - pe) / (1 - pe) };
}
const fmt = (r: ReturnType<typeof kappa>) => (r.n ? `κ = ${r.k.toFixed(2)}（一致 ${(r.po * 100).toFixed(0)}%、偶然の一致 ${(r.pe * 100).toFixed(0)}%、${r.n}件）` : "答えのそろった行がありません");
const band = (k: number) => (isNaN(k) ? "" : k >= 0.8 ? "ほぼ完全" : k >= 0.6 ? "かなり一致" : k >= 0.4 ? "中程度" : k >= 0.2 ? "わずか" : "ほとんど一致しない");

const fits = (x: string) => (/^(合う|一部合う)/.test(x) ? "合う" : /^(聞くだけ|合わない)/.test(x) ? "合わない" : "");
for (const [label, prefix, map] of [
  ["内容（5つの答え）", "相談員：内容", (x: string) => (/^(合う|一部合う|聞くだけ|合わない)$/.test(x) ? x : "")],
  ["内容（合う／合わないの2つ）", "相談員：内容", fits],
  ["要件（満たす／満たさない）", "相談員：要件", (x: string) => (/^(満たす|満たさない)$/.test(x) ? x : "")],
] as const) {
  const ca = col(A, prefix), cb = col(B, prefix);
  const pairs: [string, string][] = [];
  const diff: string[] = [];
  let skipped = 0;
  for (const [k, ra] of A.rows) {
    const rb = B.rows.get(k);
    if (!rb) continue;
    const a = map(norm(ra[ca])), b = map(norm(rb[cb]));
    if (!a || !b) { skipped++; continue; }
    pairs.push([a, b]);
    if (a !== b) diff.push(`${ra[0]}（${a} ／ ${b}）`);
  }
  const r = kappa(pairs);
  console.log(`${label}: ${fmt(r)} ${band(r.k)}。片方でも「分からない」・未記入で除いた ${skipped}件`);
  if (o.show && diff.length) console.log(`  食い違った行: ${diff.join("、")}`);
}
const only = [...A.rows.keys()].filter((k) => !B.rows.has(k)).length + [...B.rows.keys()].filter((k) => !A.rows.has(k)).length;
if (only) console.log(`注意: 片方の表にしか無い行が ${only}件あります（別の表を比べていないか確かめる）`);
console.log("目安：κ が 0.6 以上なら、その項目は人の答えを基準に使える。下回るときは、食い違った行を2人で見て基準を直す");
