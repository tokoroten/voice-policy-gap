// ③ 正しいか：判定とエージェントの正解を、人（現場の相談員など）が確かめる表を作る。記入した表から、一致の割合も出す。
// 食い違った組を優先して抜き取る（人の手間を減らす）。割合を全体に戻せるように、種類ごとの抽出率を列に残す。
//   1 D なのに判定が合う  正解は「合う制度なし」なのに、判定が合うとした組（D＝制度の不在の主張を直接ゆるがす）
//   2 見落とし            正解は合うのに、判定が合わないとした組
//   3 判定だけ yes        判定は yes、正解には無い組
//   4 判定だけ partial    判定は partial、正解には無い組
//   5 D で判定も無し      正解も判定も合う制度なし（困りごとの単位。本当に無いかを確かめる）
//   6 一致                判定と正解が合うと一致した組（一致しても正しいとは限らないので、抜き取りで確かめる）
// 表には声から作った困りごとの文が入る。data/local/ の外に出さない。配布しない
// usage:
//   npx tsx scripts/check-sheet.ts --run <analyze の出力> --gold "data/local/funnel/<名前>/gold-*.json" [--n 15] [--out data/local/funnel/<名前>/check-sheet.csv]
//   npx tsx scripts/check-sheet.ts --score <記入した表.csv>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { loadIndex } from "../src/programIndex.ts";
import type { VoiceResult } from "../src/types.ts";
import { readJson } from "../src/util.ts";
import { csvCell, parseCsv } from "./lib/csv.ts";
import { freshName, goldDir, loadGold, type Gold } from "./lib/gold.ts";
import { assertPrivateOut } from "../src/privateOut.ts";

const { values: o } = parseArgs({ options: { run: { type: "string" }, gold: { type: "string" }, n: { type: "string", default: "15" }, out: { type: "string" }, seed: { type: "string", default: "20261127" }, score: { type: "string" } } });

const HEAD = ["番号", "種類", "抽出率", "困りごとの id", "困りごと（声から。配布しない）", "この人の事情", "制度の id", "制度の名前", "判定（システム）", "判定の理由", "正解（エージェント）", "正解の理由", "相談員：内容（合う／一部合う／聞くだけ／合わない／分からない）", "相談員：要件（満たす／満たさない／分からない）", "相談員：ほかに合う制度・メモ"];
if (o.score) {
  // 記入した表から：種類ごとに、相談員の答えが判定と正解のどちらに近いか
  const [head, ...rows] = parseCsv(readFileSync(o.score, "utf-8").replace(/^﻿/, ""));
  const col = (name: string) => head!.findIndex((h) => h.startsWith(name));
  const [cK, cR, cJ, cG, cH] = [col("種類"), col("抽出率"), col("判定（システム）"), col("正解（エージェント）"), col("相談員：内容")];
  const fits = (s: string) => /^(合う|一部合う|yes|partial)/.test(s.trim());
  const by = new Map<string, { n: number; judge: number; gold: number; rate: string; blank: number }>();
  for (const r of rows) {
    const k = r[cK]!; const h = r[cH]?.trim() ?? "";
    const e = by.get(k) ?? by.set(k, { n: 0, judge: 0, gold: 0, rate: r[cR] ?? "", blank: 0 }).get(k)!;
    if (!h || h === "分からない") { e.blank++; continue; }
    e.n++;
    if (fits(h) === fits(r[cJ] ?? "")) e.judge++;
    if (fits(h) === fits(r[cG] ?? "")) e.gold++;
  }
  console.log("種類｜答えた数｜相談員と判定が一致｜相談員と正解が一致｜未記入・分からない｜抽出率");
  for (const [k, e] of by) console.log(`${k}｜${e.n}｜${e.n ? ((e.judge / e.n) * 100).toFixed(0) : "-"}%｜${e.n ? ((e.gold / e.n) * 100).toFixed(0) : "-"}%｜${e.blank}｜${e.rate}`);
  console.log("（「合う」かどうかの2値で比べる。全体の割合に戻すときは、抽出率の逆数で重みを付ける）");
  process.exit(0);
}

if (!o.run || !o.gold) throw new Error("usage: check-sheet.ts --run <dir> --gold <glob> か --score <csv>");
// 既定は正解と同じ回のフォルダ。記入済みの表を上書きしないよう、同じ名前があれば -2 などを付ける
const outFile = freshName(o.out ?? `${goldDir(o.gold!)}/check-sheet.csv`);
assertPrivateOut(outFile, "--out（相談員の確かめの表）", "--out data/local/funnel/<案件>/<実行>/check-sheet.csv");
const { gold } = loadGold(o.gold);
const ix = loadIndex(readJson<{ index: { dir: string } }>(join(o.run, "run.json")).index.dir);
const names = new Map(ix.programs.map((p) => [p.id, p.name]));
const results = readJson<VoiceResult[]>(join(o.run, "results.json")).filter((r) => r.unit && gold.get(r.id)?.policy_relevant);

const FIT = (c?: string) => c === "yes" || c === "partial";
type Item = { kind: string; r: VoiceResult; g: Gold; pid: string };
const pool = new Map<string, Item[]>();
const add = (kind: string, it: Omit<Item, "kind">) => (pool.get(kind) ?? pool.set(kind, []).get(kind)!).push({ kind, ...it });
for (const r of results) {
  const g = gold.get(r.id)!;
  const G = new Map(g.fits.filter((f) => FIT(f.content_fit)).map((f) => [f.program, f]));
  const J = new Map(r.judgments.filter((j) => FIT(j.content_fit)).map((j) => [j.id, j]));
  if (!G.size && !J.size) add("5 D で判定も無し", { r, g, pid: "" });
  for (const [pid, j] of J) {
    if (!G.size) add("1 D なのに判定が合う", { r, g, pid });
    else if (!G.has(pid)) add(j.content_fit === "yes" ? "3 判定だけ yes" : "4 判定だけ partial", { r, g, pid });
    else add("6 一致", { r, g, pid });
  }
  for (const pid of G.keys()) if (!J.has(pid)) add("2 見落とし", { r, g, pid });
}
let seed = Number(o.seed);
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const sample = <T>(xs: T[], n: number) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a.slice(0, n); };
const N = Number(o.n);
const kinds = [...pool.keys()].sort();
const lines = [HEAD.map(csvCell).join(",")];
let no = 0;
console.log(`確かめる表（各種類から最大 ${N}件）`);
for (const k of kinds) {
  const all = pool.get(k)!;
  const picked = sample(all, N);
  console.log(`  ${k}：${all.length}件から ${picked.length}件`);
  for (const it of picked) {
    const j = it.r.judgments.find((x) => x.id === it.pid);
    const f = it.g.fits.find((x) => x.program === it.pid);
    const gl = f ? `${f.content_fit}／要件 ${f.eligibility}${f.failed ? `（${f.failed}）` : ""}` : it.pid ? "（正解に無い）" : `合う制度なし（要るもの: ${it.g.need_if_none ?? ""}）`;
    const jl = j ? `${j.content_fit}／要件 ${j.eligibility}${j.failed_requirements?.length ? `（${j.failed_requirements.join("、")}）` : ""}` : it.pid ? "（合うとしなかった）" : `合う制度なし（区分: ${it.r.category}）`;
    lines.push([++no, k, `${picked.length}/${all.length}`, it.r.id, it.r.unit!.text, it.r.unit!.context, it.pid, it.pid ? names.get(it.pid) ?? "" : "（合う制度は本当に無いか。あれば「合う」とし、メモに制度名）", jl, j?.reason ?? "", gl, f?.reason ?? "", "", "", ""].map(csvCell).join(","));
  }
}
writeFileSync(outFile, "﻿" + lines.join("\r\n") + "\r\n", "utf-8");
console.log(`書き出しました: ${outFile}（${no}行。Excel で開ける。声から作った文が入るので、data/local の外に出さない）`);
