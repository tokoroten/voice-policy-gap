// 固定した Wiki の版（policy_wiki_snapshots/<版>/）を、測定の層の道具（../src/cli.ts）が読む制度データに書き出す（AGENTS.md 4.2）。
// - 制度のページ1つ → Program 1つ。要件の行 → requirements、支援の単位 → 単位（chunks.json）
// - 支援の単位は Wiki のものをそのまま使う（LLM のチャンキングをしない）。Wiki を区分の定義書として固定するため
// - 書き出す先：<out>/programs/wiki.json（制度の配列。index --programs <out>/programs）、<out>/chunks.json（制度の id → 単位）、<out>/wiki-source.json（元にした Wiki の版。Windows では programs/wiki.json と名前がぶつからないよう、WIKI.json にしない）
// usage: npx tsx agent/tools/wiki-to-programs.ts --wiki agent/policy_wiki_snapshots/<版> --out data/local/programs-wiki-<版>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AGENT_DIR, asList, loadWiki, requirementLines } from "./wiki.ts";
import type { Program, ProgramChunk } from "../../src/types.ts";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const wikiDir = resolve(arg("wiki") ?? join(AGENT_DIR, "policy_wiki"));
const out = resolve(arg("out") ?? "data/local/programs-wiki");
const { pages, errors } = loadWiki(wikiDir);
if (errors.length) throw new Error(errors.join("\n"));
const programs = pages.filter((p) => p.kind === "program").sort((a, b) => a.name.localeCompare(b.name));
const nameOf = new Map(programs.map((p) => [p.name, String(p.meta.name)]));
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const unlink = (s: string) => s.replace(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, (_, id) => nameOf.get(id.trim()) ?? id.trim());
const isQuote = (l: string) => l.trim().startsWith(">");
const unq = (l: string) => l.trim().replace(/^>\s?/, "").trim();

// 判定の一覧（カタログ）に収まるよう、単位の根拠の引用は1単位 QUOTE_CHARS 字までにする（原文の引用は Wiki に残っている）
const QUOTE_CHARS = Number(arg("quote-chars") ?? 30);
const CTX_CHARS = Number(arg("ctx-chars") ?? 120);
const EXCL_CHARS = Number(arg("excl-chars") ?? 180);
const cap = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
const capQuotes = (qs: string[]) => { const o: string[] = []; let n = 0; for (const q of qs) { if (n >= QUOTE_CHARS) break; const t = q.slice(0, QUOTE_CHARS - n); o.push(t.length < q.length ? `${t}…` : t); n += t.length; } return o; };
const outPrograms: Program[] = [];
const chunks: Record<string, ProgramChunk[]> = {};
for (const p of programs) {
  const { reqs } = requirementLines(p);
  // 支援の単位
  const unitSec = p.sections.get("支援の単位") ?? "";
  const units: { n: number; title: string; lines: string[] }[] = [];
  for (const line of unitSec.split("\n")) {
    const h = line.match(/^### \[(\d+)\]\s*(.+)$/);
    if (h) { units.push({ n: Number(h[1]), title: h[2]!.trim(), lines: [] }); continue; }
    if (units.length && line.trim()) units.at(-1)!.lines.push(line);
  }
  const pc: ProgramChunk[] = units.map((u, k) => ({
    programId: p.name,
    index: k,
    title: unlink(u.title),
    context: cap(flat(unlink(u.lines.filter((l) => !isQuote(l)).map((l) => l.trim().replace(/^- /, "")).join("。"))), CTX_CHARS),
    quotes: capQuotes(u.lines.filter(isQuote).map(unq).filter(Boolean)),
    requirements: reqs.map((r, i) => (r.units.length === 0 || r.units.includes(u.n) ? i : -1)).filter((i) => i >= 0),
  }));
  chunks[p.name] = pc;
  // 対象外（引用の行は除く。リンクは制度名に）
  const excl = (p.sections.get("対象外と、別の制度") ?? "").split("\n").filter((l) => l.trim().startsWith("- ")).map((l) => flat(unlink(l.trim().slice(2))));
  // 出典
  const sources = asList(p.meta.source as string | string[]).flatMap((s) => {
    const f = join(AGENT_DIR, s);
    if (!existsSync(f)) return [];
    const t = readFileSync(f, "utf-8");
    const urls = [...new Set(t.match(/https?:\/\/[^\s）)]+/g) ?? [])];
    const title = t.match(/^# (.+)$/m)?.[1]?.trim();
    return urls.slice(0, 3).map((url) => ({ url, title, fetched_at: t.match(/取得日?[:：]?\s*(\d{4}-\d{2}-\d{2})/)?.[1] }));
  });
  outPrograms.push({
    id: p.name,
    name: String(p.meta.name),
    kind: String(p.meta.kind ?? ""),
    issuer: String(p.meta.issuer ?? ""),
    region: String(p.meta.region ?? ""),
    topics: asList(p.meta.situations as string | string[]),
    summary: flat(p.sections.get("あらまし") ?? ""),
    body: pc.map((u) => `${u.title}：${u.context}`).join(" "),
    benefits: pc.map((u) => u.title).join("、"),
    requirements: reqs.map((r) => ({ field: "other", operator: "text", value: r.wall, raw_text: `${unlink(r.condition)}（${r.wall}）` })),
    exclusions: cap(excl.join("／"), EXCL_CHARS),
    sources: sources.length ? sources : [{ url: `wiki:${p.name}` }],
    domain: "wiki",
  });
}
mkdirSync(join(out, "programs"), { recursive: true });
writeFileSync(join(out, "programs", "wiki.json"), JSON.stringify(outPrograms, null, 1), "utf-8");
writeFileSync(join(out, "chunks.json"), JSON.stringify(chunks, null, 1), "utf-8");
const snap = join(wikiDir, "SNAPSHOT.json");
writeFileSync(join(out, "wiki-source.json"), JSON.stringify({ wiki: wikiDir, caps: { quote: QUOTE_CHARS, context: CTX_CHARS, exclusions: EXCL_CHARS }, snapshot: existsSync(snap) ? JSON.parse(readFileSync(snap, "utf-8")) : null }, null, 1), "utf-8");
console.log(`制度 ${outPrograms.length}件、支援の単位 ${Object.values(chunks).reduce((s, c) => s + c.length, 0)}件を書き出しました: ${out}`);
