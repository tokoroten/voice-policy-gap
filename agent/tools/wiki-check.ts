// policy wiki の検証（AGENTS.md 2章の 5）。エラーが 0 でなければ終了コード 1。
// - 型：冒頭の YAML の必須の項目、決まった節
// - 引用：`> ` の行が、原本（source）にそのままあるか（空白と記号は無視。「…」で省いた部分は前後をそれぞれ確かめる）
// - 要件の行の形：`- R1 | 壁 | 条件 | 単位 1,2`。単位の番号が「支援の単位」にあるか。要件ごとに引用があるか
// - リンク：[[名前]] のページがあるか。どこからもリンクされない概念のページ（警告）
// - 見本から写した Wiki（tools/wiki-from-example.ts）で、見本に入っていなかった原本（policy_processed/.not-distributed.txt）を引くページは「未検証」として数える。
//   エラーにはしないが、件数を出す。--strict で未検証もエラーにする（報告の前に、原本を取り直すか、ページを外すかを決める）
// usage: npx tsx agent/tools/wiki-check.ts [--quiet] [--strict]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { quoted } from "../../src/split.ts";
import { AGENT_DIR, asList, linksOf, loadWiki, quotesOf, requirementLines, WIKI_DIR } from "./wiki.ts";

const quiet = process.argv.includes("--quiet");
const strict = process.argv.includes("--strict");
// 見本で配られなかった原本（ファイル名。policy_processed/ からの相対）
const notDistFile = join(AGENT_DIR, "policy_processed", ".not-distributed.txt");
const notDist = new Set(existsSync(notDistFile) ? readFileSync(notDistFile, "utf-8").split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : []);
const isNotDist = (src: string) => notDist.has(src.replace(/\\/g, "/").replace(/^policy_processed\//, ""));
const unverified: string[] = [];
const { pages, errors } = loadWiki();
const warns: string[] = [];
const names = new Set(pages.map((p) => p.name));
const dup = pages.map((p) => p.name).filter((n, i, a) => a.indexOf(n) !== i);
for (const d of new Set(dup)) errors.push(`ファイル名が重なっています: ${d}`);
const PROGRAM_SECTIONS = ["あらまし", "支援の単位", "要件", "対象外と、別の制度", "関係する制度", "こんな相談に対応", "未確認・食い違い"];
const PROGRAM_META = ["id", "name", "source", "situations", "targets", "walls", "status", "updated"];
let quotesChecked = 0, quotesBad = 0;

const checkQuote = (where: string, q: string, src: string) => {
  quotesChecked++;
  const parts = q.split(/…|\.\.\./).map((s) => s.trim()).filter((s) => s.length >= 2);
  if (!parts.length || !parts.every((p) => quoted(p, src))) { quotesBad++; errors.push(`${where}: 引用が原本にありません: 「${q.slice(0, 60)}${q.length > 60 ? "…" : ""}」`); }
};

// 並行して取り込んでいる途中で、ほかの人（サブエージェント）が書く予定のページ（1行に1つの id）。リンク切れを警告にとどめる
const pendingFile = join(WIKI_DIR, ".pending.txt");
const pending = new Set(existsSync(pendingFile) ? readFileSync(pendingFile, "utf-8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : []);
// 制度のページの原本（source は1つの文字列か、配列）
const sourcesOf = (p: { meta: Record<string, unknown> }) => asList(p.meta.source as string | string[] | undefined).map(String).filter(Boolean);
const readSources = (p: { meta: Record<string, unknown> }) => sourcesOf(p).map((s) => join(AGENT_DIR, s)).filter(existsSync).map((f) => readFileSync(f, "utf-8")).join("\n");
const REVIEW = ["未確認", "確認済み"];

const linkedTo = new Map<string, number>();
for (const p of pages) for (const l of linksOf(p.body)) linkedTo.set(l, (linkedTo.get(l) ?? 0) + 1);
// 制度のページの YAML（situations / targets / walls）に名前が出ていれば、その概念のページはつながっている
for (const p of pages) for (const k of ["situations", "targets", "walls"]) for (const n of asList(p.meta[k])) linkedTo.set(n, (linkedTo.get(n) ?? 0) + 1);
// 制度のページの YAML に出てくる名前に、概念のページがあるか（全部の概念のページができたあとの点検で使う）
const conceptNames = new Set(pages.filter((p) => p.kind !== "program").map((p) => p.name));
if (conceptNames.size) for (const p of pages.filter((x) => x.kind === "program")) for (const k of ["situations", "targets", "walls"]) for (const n of asList(p.meta[k])) if (!conceptNames.has(n)) warns.push(`${p.name}: ${k} の「${n}」に概念のページがありません`);

for (const p of pages) {
  const at = p.path.replace(/\\/g, "/").replace(`${WIKI_DIR.replace(/\\/g, "/")}/`, "");
  for (const l of linksOf(p.body)) {
    if (names.has(l)) continue;
    // 原本はあるが、ページがまだ無い制度（並行して取り込んでいる途中）は警告にとどめる
    if (existsSync(join(AGENT_DIR, "policy_processed", `${l}.md`)) || pending.has(l)) warns.push(`${at}: リンク先の制度のページがまだありません: [[${l}]]`);
    else errors.push(`${at}: リンク先のページがありません: [[${l}]]`);
  }
  if (p.kind !== "program") {
    // 概念のページの引用は、リンク先の制度の原本のどれかにあればよい
    const linked = linksOf(p.body).flatMap((l) => pages.filter((x) => x.name === l && x.kind === "program"));
    const srcs = linked.map(readSources).join("\n");
    // リンク先に、見本で配られなかった原本を引く制度があれば、見つからない引用はその原本にあるのかもしれない（未検証にする）
    const partial = linked.some((x) => sourcesOf(x).some(isNotDist));
    for (const q of quotesOf(p.body)) {
      const before = errors.length;
      checkQuote(at, q, srcs);
      if (partial && errors.length > before) { unverified.push(errors.pop()!.replace("引用が原本にありません", "引用を確かめられません（リンク先の原本が見本に無い）")); quotesBad--; }
    }
    if (!(linkedTo.get(p.name) ?? 0)) warns.push(`${at}: どこからもリンクされていません`);
    continue;
  }
  for (const k of PROGRAM_META) if (p.meta[k] === undefined || p.meta[k] === "") errors.push(`${at}: YAML に ${k} がありません`);
  if (p.meta.id && p.meta.id !== p.name) errors.push(`${at}: id（${p.meta.id}）とファイル名が違います`);
  if (p.meta.status && !["検証済み", "要確認"].includes(String(p.meta.status))) errors.push(`${at}: status は 検証済み か 要確認 です`);
  for (const s of PROGRAM_SECTIONS) if (!p.sections.has(s)) errors.push(`${at}: 節「${s}」がありません`);
  if (p.meta.review !== undefined && !REVIEW.includes(String(p.meta.review))) errors.push(`${at}: review は ${REVIEW.join(" か ")} です`);
  const missing = sourcesOf(p).filter((s) => !existsSync(join(AGENT_DIR, s)));
  for (const m of missing) (isNotDist(m) ? unverified : errors).push(`${at}: 原本がありません: ${m}（このページの引用は確かめていません）${isNotDist(m) ? "。見本で配られなかった原本" : ""}`);
  // 原本が欠けていても、要件の行の形などは確かめる（引用の照合だけを飛ばす。飛ばしたことは上のエラーに書く）
  if (sourcesOf(p).length && !missing.length) { const src = readSources(p); for (const q of quotesOf(p.body)) checkQuote(at, q, src); }
  // 要件の行
  const units = [...(p.sections.get("支援の単位") ?? "").matchAll(/^### \[(\d+)\]/gm)].map((m) => Number(m[1]));
  if (!units.length) errors.push(`${at}: 支援の単位（### [1] …）がありません`);
  const { reqs, bad } = requirementLines(p);
  for (const b of bad) errors.push(`${at}: 要件の行の形が違います: ${b.slice(0, 70)}`);
  for (const r of reqs) {
    for (const u of r.units) if (!units.includes(u)) errors.push(`${at}: ${r.id} の単位 ${u} がありません`);
    if (!r.quotes.length) errors.push(`${at}: ${r.id} に引用がありません`);
  }
  const ids = reqs.map((r) => r.id);
  for (const d of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) errors.push(`${at}: 要件の番号が重なっています: ${d}`);
  const examples = (p.sections.get("こんな相談に対応") ?? "").split("\n").filter((l) => l.trim().startsWith("- ")).length;
  if (examples < 3) warns.push(`${at}: 「こんな相談に対応」の例が ${examples}個です（5〜8個）`);
  if (!asList(p.meta.situations).length) warns.push(`${at}: situations が空です`);
}

const programs = pages.filter((p) => p.kind === "program").length;
console.log(`ページ ${pages.length}（制度 ${programs}、対象者 ${pages.filter((p) => p.kind === "target").length}、壁 ${pages.filter((p) => p.kind === "wall").length}、場面 ${pages.filter((p) => p.kind === "situation").length}）。引用 ${quotesChecked}件のうち原本に無い ${quotesBad}件`);
if (!quiet) for (const w of warns) console.log(`警告: ${w}`);
if (strict) errors.push(...unverified.splice(0));
if (!quiet) for (const u of unverified) console.log(`未検証: ${u}`);
for (const e of errors) console.log(`エラー: ${e}`);
console.log(`エラー ${errors.length}件、警告 ${warns.length}件${unverified.length ? `、未検証 ${new Set(unverified.map((u) => u.split(": ")[0])).size}ページ（引用と原本 ${unverified.length}件。見本で配られなかった原本 ${notDist.size}件を引くか、それを引く制度にリンクしているページ。報告の前に、原本を取り直すかページを外す。guide/procedures.md 4.0）` : ""}`);
if (errors.length) process.exit(1);
