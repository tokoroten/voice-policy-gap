// 作業の履歴（Git を使わない人のための、ローカルの版の記録）。AGENTS.md 2章の 6、7章。
// - save：前回の記録から変わったファイルだけを history/versions/<時刻>/ に写し、全体の一覧（ハッシュ）を残す
// - list：記録の一覧
// - diff：2つの記録のあいだで、足した・変えた・消したファイル（と、変えた行の数）
// - restore：ある記録の時点のファイルに戻す（戻す前に、今の状態を save する）
// 写さないもの：声（voice_*）、版の写し（policy_wiki_snapshots）、Wiki のベクトル（policy_wiki_vectors。wiki-embed.ts で作り直せる）、履歴の写しそのもの（history/versions。作業記録 history/journal は写す）、道具が作る一覧（views、.digest.md、.gaps.md）、鍵のファイル（.env、.env.*。.env.example は写す）、配られた見本の Wiki（examples/policy-wiki-*。一式の MANIFEST.json にハッシュがある。現場の Wiki に写したら、写した先で記録される）
// policy_processed/ の原本は変えない約束なので、一覧（ハッシュ）にだけ載せ、中身は最初に1回だけ写す
// usage:
//   npx tsx agent/tools/history.ts save "<何をしたか（短く）>"
//   npx tsx agent/tools/history.ts list
//   npx tsx agent/tools/history.ts diff [<記録 A> [<記録 B>]]   （省略すると、直前の記録と今）
//   npx tsx agent/tools/history.ts restore <記録> <ファイル（リポジトリの一番上からの相対。例：agent/AGENTS.md）>
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { AGENT_DIR } from "./wiki.ts";

const HIST = join(AGENT_DIR, "history", "versions");
/** 記録の対象：リポジトリの一番上から見たパス。agent/ のほか、測定の道具・プロンプト・文書・試験・設定（納品する手法一式）。data/（声や手元のデータ）は入れない */
const ROOT = dirname(AGENT_DIR);
const INCLUDE_DIRS = [".agents", "agent", "src", "scripts", "prompts", "docs", "test", "config", "eval", "examples", "pipeline", "release"];
const INCLUDE_TOP = /^[^/]+\.(json|md)$/;
// 声と、声から作ったものは写さない：voice_*、agent/data（道具を agent/ から回したときにできる）、どの階層の data/local も
const SKIP_DIR = /^agent\/(voice_[^/]*|data|policy_wiki_snapshots|policy_wiki_vectors|history\/versions)(\/|$)|(^|\/)data\/local(\/|$)|(^|\/)(node_modules|\.git)(\/|$)|^agent\/policy_wiki\/views(\/|$)|^examples\/policy-wiki-[^/]*(\/|$)|^package-lock\.json$/;
// 鍵のファイル（.env、.env.local など）は写さない（履歴から鍵が漏れないように。.env.example は写す）
const SKIP_FILE = /(^|\/)(\.digest\.md|\.gaps\.md|\.env|\.env\.(?!example$)[^/]+)$/;

type Manifest = { id: string; createdAt: string; note: string; files: Record<string, string> };

const pad = (n: number) => String(n).padStart(2, "0");
const stamp = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; };
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 16);

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    const rel = relative(ROOT, p).replace(/\\/g, "/");
    if (statSync(p).isDirectory()) { if (!SKIP_DIR.test(rel)) walk(p, out); }
    else if (!SKIP_DIR.test(rel) && !SKIP_FILE.test(rel)) out.push(rel);
  }
  return out;
}
const current = () => {
  const files = [
    ...INCLUDE_DIRS.filter((d) => existsSync(join(ROOT, d))).flatMap((d) => walk(join(ROOT, d))),
    ...readdirSync(ROOT).filter((f) => INCLUDE_TOP.test(f) && !SKIP_DIR.test(f) && !SKIP_FILE.test(f) && statSync(join(ROOT, f)).isFile()),
  ];
  return Object.fromEntries(files.sort().map((r) => [r, sha(join(ROOT, r))]));
};
// 2026-11-27_185851 より前の記録は、agent/ からの位置で書いてある（legacy）。読むときに agent/ を付けて、今の書き方にそろえる
type Rec = Manifest & { legacy?: boolean };
const normalize = (m: Manifest): Rec => (Object.keys(m.files).some((k) => k.startsWith("agent/")) ? m : { ...m, legacy: true, files: Object.fromEntries(Object.entries(m.files).map(([k, v]) => [`agent/${k}`, v])) });
const records = (): Rec[] => (existsSync(HIST) ? readdirSync(HIST).filter((d) => existsSync(join(HIST, d, "MANIFEST.json"))).sort().map((d) => normalize(JSON.parse(readFileSync(join(HIST, d, "MANIFEST.json"), "utf-8")) as Manifest)) : []);
const copyPath = (m: Rec, rel: string) => join(HIST, m.id, "files", m.legacy ? rel.replace(/^agent\//, "") : rel);
const find = (id: string) => { const r = records().find((m) => m.id === id || m.id.startsWith(id)); if (!r) throw new Error(`記録がありません: ${id}`); return r; };
/** ある記録の時点のファイルの中身がある場所（その記録か、それより前の記録の写し） */
const locate = (rec: Manifest, rel: string) => {
  const h = rec.files[rel];
  if (!h) return undefined;
  for (const m of records().filter((x) => x.id <= rec.id).reverse()) if (m.files[rel] === h && existsSync(copyPath(m, rel))) return copyPath(m, rel);
  return undefined;
};
const changes = (a: Record<string, string>, b: Record<string, string>) => ({
  added: Object.keys(b).filter((k) => !(k in a)),
  changed: Object.keys(b).filter((k) => k in a && a[k] !== b[k]),
  removed: Object.keys(a).filter((k) => !(k in b)),
});
const lines = (f?: string) => (f && existsSync(f) ? readFileSync(f, "utf-8").split(/\r?\n/) : []);
const lineDiff = (x: string[], y: string[]) => { const sx = new Set(x), sy = new Set(y); return { plus: y.filter((l) => !sx.has(l)).length, minus: x.filter((l) => !sy.has(l)).length }; };

function save(note: string): Manifest | undefined {
  const files = current();
  const prev = records().at(-1);
  const c = changes(prev?.files ?? {}, files);
  if (prev && !c.added.length && !c.changed.length && !c.removed.length) { console.log(`変わったファイルはありません（直前の記録 ${prev.id}）`); return undefined; }
  const id = stamp();
  const dir = join(HIST, id);
  for (const rel of [...c.added, ...c.changed]) { const to = join(dir, "files", rel); mkdirSync(dirname(to), { recursive: true }); copyFileSync(join(ROOT, rel), to); }
  const m: Manifest = { id, createdAt: new Date().toISOString(), note, files };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "MANIFEST.json"), JSON.stringify(m, null, 1), "utf-8");
  writeFileSync(join(dir, "CHANGES.md"), [`# ${id} ${note}`, "", `足した ${c.added.length}、変えた ${c.changed.length}、消した ${c.removed.length}（直前の記録: ${prev?.id ?? "なし"}）`, "", ...c.added.map((f) => `- 足した: ${f}`), ...c.changed.map((f) => `- 変えた: ${f}`), ...c.removed.map((f) => `- 消した: ${f}`), ""].join("\n"), "utf-8");
  console.log(`記録しました: ${id}（足した ${c.added.length}、変えた ${c.changed.length}、消した ${c.removed.length}）${note}`);
  return m;
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "save") save(rest.join(" ") || "（メモなし）");
else if (cmd === "list") for (const m of records()) { const p = records().filter((x) => x.id < m.id).at(-1); const c = changes(p?.files ?? {}, m.files); console.log(`${m.id}｜足 ${c.added.length} 変 ${c.changed.length} 消 ${c.removed.length}｜${m.note}`); }
else if (cmd === "diff") {
  const rs = records();
  const a = rest[0] ? find(rest[0]) : rs.at(-1);
  if (!a) throw new Error("記録がありません。先に save してください");
  const bFiles = rest[1] ? find(rest[1]).files : current();
  const bRec = rest[1] ? find(rest[1]) : undefined;
  const c = changes(a.files, bFiles);
  console.log(`${a.id} → ${bRec?.id ?? "今"}：足した ${c.added.length}、変えた ${c.changed.length}、消した ${c.removed.length}`);
  for (const f of c.added) console.log(`  + ${f}`);
  for (const f of c.changed) { const d = lineDiff(lines(locate(a, f)), lines(bRec ? locate(bRec, f) : join(ROOT, f))); console.log(`  ~ ${f}（+${d.plus} -${d.minus} 行）`); }
  for (const f of c.removed) console.log(`  - ${f}`);
} else if (cmd === "restore") {
  const [id, rel] = rest;
  if (!id || !rel) throw new Error("usage: history.ts restore <記録> <ファイル>");
  const rec = find(id);
  const src = locate(rec, rel.replace(/\\/g, "/"));
  if (!src) throw new Error(`${rec.id} の時点の ${rel} の写しがありません`);
  save(`restore の前の状態（${rec.id} の ${rel} に戻す前）`);
  mkdirSync(dirname(join(ROOT, rel)), { recursive: true });
  copyFileSync(src, join(ROOT, rel));
  console.log(`${rel} を ${rec.id} の時点に戻しました。作業記録に、戻した理由を書いてください`);
} else console.log("usage: history.ts save \"<メモ>\" | list | diff [<A> [<B>]] | restore <記録> <ファイル>");
