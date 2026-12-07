// 配られた見本の Wiki（../examples/<名前>/）を、この現場の Wiki の初版として写す（guide/procedures.md 4.0）。
// - 現場の Wiki がまだ空のときだけ動く（制度のページが1つでもあれば止める）
// - 現場にもう同じ名前のファイル（原本、調査の記録など）があれば、上書きせずに現場のものを残し、一覧を出す
// - --dry-run は、何も書かない（写す数と、残す現場のファイルを数えるだけ）
// - 写すもの：policy_wiki/ の制度・場面・概念のページと目次、policy_processed/ の原本（再配布できたものだけ）、
//   見本で配られなかった原本の一覧（policy_processed/.not-distributed.txt）、不足の台帳、調査の記録、source-licenses.json（現場のものが空のときだけ）
// - 配られなかった原本を引くページは、wiki-check で「未検証」として数える（エラーにはしない。報告の前に、取り直すか外すかを決める）
// - 写したあと、policy_wiki/log.md に1行足す。目次と一覧（wiki-index.ts、wiki-views.ts）は、このあと回す
// usage: npx tsx agent/tools/wiki-from-example.ts [--example ../examples/policy-wiki-national] [--dry-run]
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { AGENT_DIR, WIKI_DIR } from "./wiki.ts";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const dry = process.argv.includes("--dry-run");
const ROOT = dirname(AGENT_DIR);
const exRoot = join(ROOT, "examples");
const examples = existsSync(exRoot) ? readdirSync(exRoot).filter((d) => existsSync(join(exRoot, d, "policy_wiki"))) : [];
const ex = resolve(arg("example") ?? (examples.length === 1 ? join(exRoot, examples[0]!) : ""));
if (!ex || !existsSync(join(ex, "policy_wiki"))) throw new Error(`見本が見つかりません。--example で指定してください（候補: ${examples.join(", ") || "なし"}）`);

const mdIn = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".md")) : []);
const have = mdIn(join(WIKI_DIR, "programs")).length;
if (have) throw new Error(`この現場の Wiki には、もう制度のページが ${have}件あります。見本で上書きしないため止めます`);

let copied = 0;
const kept: string[] = [];
const copyTree = (from: string, to: string, skip?: (rel: string) => boolean, rel = "", overwrite = false) => {
  if (!existsSync(from)) return;
  if (statSync(from).isDirectory()) { for (const f of readdirSync(from)) copyTree(join(from, f), join(to, f), skip, rel ? `${rel}/${f}` : f, overwrite); return; }
  if (skip?.(rel)) return;
  // 現場に同じ名前のファイルがあれば、中身が違うときは残す（現場が置いた原本や調査の記録を、見本で消さない）
  if (!overwrite && existsSync(to)) {
    if (!readFileSync(to).equals(readFileSync(from))) kept.push(to.slice(dirname(AGENT_DIR).length + 1).replace(/\\/g, "/"));
    return;
  }
  if (!dry) { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to); }
  copied++;
};
// 目次と一覧は道具で作り直すので、写さない（log.md は現場のものを残す）
copyTree(join(ex, "policy_wiki"), WIKI_DIR, (r) => r === "log.md" || r === "index.md" || r.startsWith("views/"));
copyTree(join(ex, "policy_processed"), join(AGENT_DIR, "policy_processed"));
copyTree(join(ex, "policy_research"), join(AGENT_DIR, "policy_research"));
// 不足の台帳：現場のものがひな形のまま（REQ の行が無い）なら、見本のものに替える
const reqFile = join(AGENT_DIR, "policy_requests.md");
// 配ったひな形のまま（見出し、説明の1文、「状態:」の行だけ）なら置き換える。ほかに1行でも書き足しがあれば、現場のメモとして残す
const untouched = (t: string) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  .every((l) => l.startsWith("#") || l.startsWith("状態:") || l.startsWith("Wiki に足りない制度・資料の候補と"));
if (existsSync(join(ex, "policy_requests.md")) && (!existsSync(reqFile) || untouched(readFileSync(reqFile, "utf-8")))) {
  copyTree(join(ex, "policy_requests.md"), reqFile, undefined, "", true);
  const t = readFileSync(join(ex, "policy_requests.md"), "utf-8");
  if (!dry) writeFileSync(reqFile, t.replace(/^(# [^\n]*\n)/, `$1\n> **見本から写した台帳です。** 「採用」「取り込み済み」などの判断と根拠の数字は、見本を作った現場（試作）のもので、この現場の利用者の判断ではありません。この現場で採否を決め直すまでは、参考として扱います（guide/procedures.md 4.0）。\n`), "utf-8");
}
else console.log("注意: 不足の台帳（policy_requests.md）に現場の書き足しがあるので、現場のものを残しました。見本の台帳は examples/ にあります");
// 利用条件の設定：現場のものが空（hosts が無い）なら、見本のものを写す
const licFile = join(AGENT_DIR, "source-licenses.json");
const licEmpty = !existsSync(licFile) || !Object.keys((JSON.parse(readFileSync(licFile, "utf-8")) as { hosts?: object }).hosts ?? {}).length;
if (licEmpty && existsSync(join(ex, "source-licenses.json"))) copyTree(join(ex, "source-licenses.json"), licFile, undefined, "", true);

// 見本で配られなかった原本（build-release が書く一覧）
const notDist = join(ex, "policy_processed", ".not-distributed.txt");
const missing = existsSync(notDist) ? readFileSync(notDist, "utf-8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
// 手元の日付（UTC で作ると、日本の朝 9時より前は前の日になり、wiki-snapshot の日付と食い違う）
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
if (!dry) appendFileSync(join(WIKI_DIR, "log.md"), `\n## [${today}] example | ${ex.split(/[\\/]/).pop()} を初版として写した（ファイル ${copied}件。配られなかった原本 ${missing.length}件は未検証）\n`, "utf-8");
console.log(`${dry ? "（試しに数えただけ。何も書いていない）" : ""}見本 ${ex} を写しました：ファイル ${copied}件`);
if (kept.length) console.log(`現場に同じ名前の別のファイルがあったので、上書きせずに現場のものを残しました：${kept.length}件（${kept.slice(0, 10).join(", ")}${kept.length > 10 ? " ほか" : ""}）。見本のものと比べるかは、利用者と決める`);
console.log(`配られなかった原本 ${missing.length}件を引くページは、wiki-check で「未検証」になります（一覧: ${join("examples", ex.split(/[\\/]/).pop()!, "EXCLUDED_SOURCES.md")}）`);
console.log("次に：npx tsx agent/tools/wiki-index.ts → npx tsx agent/tools/wiki-views.ts → npx tsx agent/tools/wiki-check.ts");
if (!dry) writeFileSync(join(AGENT_DIR, "policy_processed", ".from-example"), `${ex.split(/[\\/]/).pop()}\n${today}\n`, "utf-8");
