// 静的レポートを確かめる：声の原文（分割の文・文脈・引用・HyDE）がページに入っていないか、区分の件数が summary.json と同じか。
// --aggregate-only のページなら、困りごとごとの行（id）も入っていないかを見る。
// --text：Markdown などの文のレポート（skill vpg-report）。原文の漏れと、困りごとの id だけを見る（区分の表は見ない）
// 完成版（agent/voice_result/ の中のファイルか --final）は、id が1つでもあれば止める。下書きは id を数えるだけ
// --bulk：大量の声の照合（guide/bulk.md）のレポート。<run> は設定の run（sample.jsonl・units.jsonl がある場所）。
//   声の原文（20字の連なり。3件以上の声に出る言い回しは、よくある言い方として数えない）、一件ずつの言い換え（困りごとの文そのまま）、声と困りごとの id が入っていないかを見る
// 分析の結果のレポートは、元の声（run.json の声のファイル）と困りごとの文の 20字の連なりも照らす（途中の一文を写したときも当たる）
// usage: npx tsx scripts/report-check.ts <analyze の出力フォルダ> [--html <レポート（既定は <run>/report.html）>] [--aggregate-only] [--text] [--final] [--voices <声のファイル（移したとき）>]
//        npx tsx scripts/report-check.ts --bulk <大量照合の run> --html <レポート（.md か .html）>
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CATEGORIES } from "../src/types.ts";
import { findLeaks, findWindowLeaks, hasToken, runVoiceTexts } from "../src/reportGuard.ts";
import { isUnderRepo } from "../src/privateOut.ts";

const { positionals, values: o } = parseArgs({ allowPositionals: true, options: { html: { type: "string" }, "aggregate-only": { type: "boolean" }, text: { type: "boolean" }, bulk: { type: "string" }, final: { type: "boolean" }, voices: { type: "string" } } });
// 利用者に渡す完成版（agent/voice_result/ の中か --final）は、id が1つでもあれば止める
const isFinal = (file: string) => !!o.final || isUnderRepo(file, "agent/voice_result");
if (o.bulk) {
  if (!o.html) throw new Error("usage: report-check.ts --bulk <大量照合の run> --html <レポート>");
  const page = readFileSync(o.html, "utf-8");
  const jsonl = (p: string) => (existsSync(p) ? readFileSync(p, "utf-8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);
  const posts = jsonl(join(o.bulk, "sample.jsonl")) as { sid?: string; text?: string }[];
  const units = jsonl(join(o.bulk, "units.jsonl")) as { uid?: string; sid?: string; t?: string }[];
  if (!posts.length || !units.length) throw new Error(`${o.bulk} に sample.jsonl と units.jsonl がそろっていません（設定の run を渡す。片方だけでは確かめられないので止める）`);
  let raw = 0, para = 0, idHit = 0;
  // ページと重なる 20字の連なりを、声ごとに集める。3件以上の声に出る連なりは、よくある言い方（制度の名前や決まり文句）として外す
  const leaked = findWindowLeaks(page, posts.map((p, i) => ({ id: p.sid ?? `#${i + 1}`, text: p.text ?? "" })));
  raw = leaked.length;
  for (const sid of leaked.slice(0, 3)) console.log("原文の漏れ:", sid);
  for (const u of units) if (u.t && u.t.length >= 12 && page.includes(u.t)) { para++; if (para < 4) console.log("言い換えがそのまま:", u.uid); }
  const ids = new Set([...posts.map((p) => p.sid), ...units.flatMap((u) => [u.uid, u.sid])].filter((x): x is string => !!x));
  for (const id of ids) if (hasToken(page, id)) { idHit++; if (idHit < 4) console.log("id:", id); }
  console.log(`声 ${posts.length}件・困りごと ${units.length}件と照合：原文の漏れ ${raw}件、一件ずつの言い換えそのまま ${para}件、id ${idHit}件`);
  console.log("（件数の少ない話題や、まれな事情を伏せたかは、人が読んで確かめる。AGENTS.md 規則 4）");
  process.exit(raw || para || idHit ? 1 : 0);
}
const run = positionals[0];
if (!run) throw new Error("usage: report-check.ts <analyze の出力フォルダ> [--html <レポートの HTML>] [--aggregate-only]");
const htmlFile = o.html ?? join(run, "report.html");
if (!existsSync(htmlFile)) throw new Error(`レポートがありません: ${htmlFile}（vpg report の --out に書いたときは --html で場所を渡す）`);
const html = readFileSync(htmlFile, "utf-8");
const res = JSON.parse(readFileSync(join(run, "results.json"), "utf-8"));
const old = JSON.parse(readFileSync(join(run, "summary.json"), "utf-8"));
// 原文（分割の文・文脈・引用・HyDE。8文字以上）と、困りごと・声の id
const found = findLeaks(html, res);
// 元の声と困りごとの文の一部（20字の連なり）が写っていないか。文をそのまま写さず、途中の一文を写したときも当たる
const vt = runVoiceTexts(run, res, o.voices);
const partial = findWindowLeaks(html, vt.texts).filter((id) => !found.leaks.includes(id));
const leaks = found.leaks.length + partial.length;
for (const id of [...found.leaks, ...partial].slice(0, 3)) console.log("LEAK:", id);
console.log(`原文の照合 ${found.checked}件、ページに入っていた ${found.leaks.length}件。声と困りごとの文の一部（20字の連なり）が写っていた ${partial.length}件`);
if (!vt.rawFound) console.log(`注意: 元の声のファイルが見つからないので、困りごとの文だけで照らしました（${vt.rawFile ?? "run.json に記録なし"}）。声を移したときは --voices <声のファイル> で渡す`);
const final = isFinal(htmlFile);
const ids = o["aggregate-only"] || o.text || final ? found.ids.length : 0;
if (o["aggregate-only"] || o.text || final) console.log(`困りごと・声の id が入っていた ${found.ids.length}件${found.ids.length ? (final || o["aggregate-only"] ? "（完成版には入れない）" : "（下書きなら止めない。完成版では消す）") : ""}`);
if (o.text) process.exit(leaks || (final && ids) ? 1 : 0);
// 件数の一致：ページの区分の表と summary.json（区分の名前の行だけを見る。LLM の呼び出しの表などは見ない）
const known = new Set<string>(CATEGORIES);
// 集計だけの版は、小さな数を「N 未満」と書く。そのときは summary.json の値が 1 以上 N 未満かを見る
const cells = [...html.matchAll(/<tr><td>([^<]+)<\/td><td>[^<]*<\/td><td class="num">([\d,]+|\d+ 未満)<\/td>/g)].map((m) => [m[1]!, m[2]!] as const).filter(([c]) => known.has(c));
const same = (cell: string, v: number) => { const lt = /^(\d+) 未満$/.exec(cell); return lt ? v > 0 && v < Number(lt[1]) : Number(cell.replace(/,/g, "")) === v; };
let mismatch = 0;
for (const [c, v] of cells) if (!same(v, old.byCategory[c] ?? 0)) { mismatch++; console.log("差:", c, "ページ", v, "summary.json", old.byCategory[c] ?? 0); }
const walls = Number(html.match(/<div class="v">([\d,]+)<\/div><div class="k">要件の壁/)?.[1]?.replace(/,/g, "") ?? NaN);
console.log(`区分 ${cells.length}行、summary.json との差 ${mismatch}行。要件の壁: ページ ${Number.isNaN(walls) ? "（無し）" : walls} / summary.json ${old.requirementWalls.length}`);
if (!cells.length) console.log("注意: ページに区分の表が見つかりませんでした");
if (leaks || ids || mismatch || !cells.length || (!Number.isNaN(walls) && walls !== old.requirementWalls.length)) process.exit(1);
