// Wiki の版を固定する（測定の層で使う。AGENTS.md 4.2）。
// policy_wiki/ の中身のハッシュを版の ID にし、policy_wiki_snapshots/<日付>-<ID>/ に写しを置く。
// 測定（一括処理）は、この写しを区分の定義書として使い、実行の記録に版の ID を残す。
// usage: npx tsx agent/tools/wiki-snapshot.ts            （写しを作る。同じ中身の写しがあれば作らない）
//        npx tsx agent/tools/wiki-snapshot.ts --id-only  （今の中身の版の ID だけを出す）
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { sha256 } from "../../src/util.ts";
import { AGENT_DIR, WIKI_DIR } from "./wiki.ts";

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
// 作業の記録（log.md）、要点の書き出し（.digest.md など）、人向けの一覧（views/）は版に含めない（中身の定義ではないため）
const files = walk(WIKI_DIR).map((p) => relative(WIKI_DIR, p).replace(/\\/g, "/")).filter((f) => f !== "log.md" && !f.startsWith(".") && !f.startsWith("views/")).sort();
const id = sha256(files.map((f) => `${f}\n${sha256(readFileSync(join(WIKI_DIR, f), "utf-8"))}`).join("\n")).slice(0, 12);
if (process.argv.includes("--id-only")) { console.log(id); process.exit(0); }

const root = join(AGENT_DIR, "policy_wiki_snapshots");
mkdirSync(root, { recursive: true });
const have = readdirSync(root).find((d) => d.endsWith(`-${id}`));
if (have) { console.log(`同じ中身の写しがあります: ${join(root, have)}（版 ${id}）`); process.exit(0); }
const d = new Date(); const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dir = join(root, `${ymd}-${id}`);
for (const f of files) { mkdirSync(join(dir, f, ".."), { recursive: true }); cpSync(join(WIKI_DIR, f), join(dir, f)); }
writeFileSync(join(dir, "SNAPSHOT.json"), JSON.stringify({ id, createdAt: new Date().toISOString(), files: files.length, programs: files.filter((f) => f.startsWith("programs/")).length }, null, 1), "utf-8");
if (!existsSync(join(dir, "index.md"))) console.log("注意: index.md がありません。先に wiki-index.ts を回してください");
console.log(`写しを作りました: ${dir}（版 ${id}、ファイル ${files.length}件）`);
