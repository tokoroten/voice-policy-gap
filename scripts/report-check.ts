// 静的レポートを確かめる：声の原文（分割の文・文脈・引用・HyDE）がページに入っていないか、区分の件数が summary.json と同じか。
// --aggregate-only のページなら、困りごとごとの行（id）も入っていないかを見る。
// --text：Markdown などの文のレポート（skill vpg-report）。原文の漏れと、困りごとの id だけを見る（区分の表は見ない）
// usage: npx tsx scripts/report-check.ts <analyze の出力フォルダ> [--html <レポート（既定は <run>/report.html）>] [--aggregate-only] [--text]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CATEGORIES } from "../src/types.ts";

const { positionals, values: o } = parseArgs({ allowPositionals: true, options: { html: { type: "string" }, "aggregate-only": { type: "boolean" }, text: { type: "boolean" } } });
const run = positionals[0];
if (!run) throw new Error("usage: report-check.ts <analyze の出力フォルダ> [--html <レポートの HTML>] [--aggregate-only]");
const htmlFile = o.html ?? join(run, "report.html");
if (!existsSync(htmlFile)) throw new Error(`レポートがありません: ${htmlFile}（vpg report の --out に書いたときは --html で場所を渡す）`);
const html = readFileSync(htmlFile, "utf-8");
const res = JSON.parse(readFileSync(join(run, "results.json"), "utf-8"));
const old = JSON.parse(readFileSync(join(run, "summary.json"), "utf-8"));
// 原文が入っていないか（分割の文・文脈・引用・HyDE）。8文字以上のものだけ見る
let leaks = 0, checked = 0;
for (const r of res) {
  const raws = [r.unit?.text, r.unit?.context, r.unit?.awareness_quote, r.unit?.tried_quote, r.unaware_quote, ...(r.hyde ?? []).map((h: any) => h.text)].filter((x) => x && x.length >= 8);
  for (const t of raws) { checked++; if (html.includes(t) || html.includes(JSON.stringify(t).slice(1, -1))) { leaks++; if (leaks < 4) console.log("LEAK:", r.id); } }
}
console.log(`原文の照合 ${checked}件、ページに入っていた ${leaks}件`);
if (o.text) {
  // 文のレポート：区分の表は無い。困りごとの id（声の id を含む）が入っていないかも見る（配る版のため。内部の版なら、出ても止めない）
  const idHits = res.filter((r: any) => r.id && html.includes(String(r.id))).length;
  console.log(`困りごとの id が入っていた ${idHits}件${idHits ? "（配る版では消す）" : ""}`);
  process.exit(leaks ? 1 : 0);
}
// 集計だけのページに、困りごとごとの id が入っていないか
let ids = 0;
if (o["aggregate-only"]) {
  for (const r of res) if (r.id && html.includes(String(r.id))) ids++;
  console.log(`集計だけのページ：困りごとの id が入っていた ${ids}件`);
}
// 件数の一致：ページの区分の表と summary.json（区分の名前の行だけを見る。LLM の呼び出しの表などは見ない）
const known = new Set<string>(CATEGORIES);
const cells = [...html.matchAll(/<tr><td>([^<]+)<\/td><td>[^<]*<\/td><td class="num">([\d,]+)<\/td>/g)].map((m) => [m[1]!, Number(m[2]!.replace(/,/g, ""))] as const).filter(([c]) => known.has(c));
let mismatch = 0;
for (const [c, v] of cells) if ((old.byCategory[c] ?? 0) !== v) { mismatch++; console.log("差:", c, "ページ", v, "summary.json", old.byCategory[c] ?? 0); }
const walls = Number(html.match(/<div class="v">([\d,]+)<\/div><div class="k">要件の壁/)?.[1]?.replace(/,/g, "") ?? NaN);
console.log(`区分 ${cells.length}行、summary.json との差 ${mismatch}行。要件の壁: ページ ${Number.isNaN(walls) ? "（無し）" : walls} / summary.json ${old.requirementWalls.length}`);
if (!cells.length) console.log("注意: ページに区分の表が見つかりませんでした");
if (leaks || ids || mismatch || !cells.length || (!Number.isNaN(walls) && walls !== old.requirementWalls.length)) process.exit(1);
