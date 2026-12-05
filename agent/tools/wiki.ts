// policy wiki の読み込み（AGENTS.md 3章の型）。検証・目次・照合の道具が使う。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** agent フォルダ（この道具の1つ上）。どこから実行しても同じ場所を指す（Codex や Claude Code で agent/ だけを開いてもよい） */
export const AGENT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
export const WIKI_DIR = join(AGENT_DIR, "policy_wiki");

export interface Page {
  /** ファイル名（拡張子なし）。リンクの名前 */
  name: string;
  path: string;
  kind: "program" | "target" | "wall" | "situation" | "other";
  meta: Record<string, string | string[]>;
  body: string;
  /** 節の見出し（## ）ごとの本文 */
  sections: Map<string, string>;
}

export interface RequirementLine {
  id: string;
  wall: string;
  condition: string;
  units: number[];
  quotes: string[];
  line: number;
}

/** YAML の最小限の読み取り（key: value と key: [a, b] だけ） */
export function parseFrontmatter(text: string): { meta: Record<string, string | string[]>; body: string } | null {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return null;
  const meta: Record<string, string | string[]> = {};
  for (const line of m[1]!.split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const v = kv[2]!.trim();
    meta[kv[1]!] = v.startsWith("[") && v.endsWith("]") ? v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean) : v.replace(/^["']|["']$/g, "");
  }
  return { meta, body: m[2]! };
}

export function sectionsOf(body: string): Map<string, string> {
  const s = new Map<string, string>();
  let cur = "";
  for (const line of body.split("\n")) {
    const h = line.match(/^## (.+)$/);
    if (h) { cur = h[1]!.trim(); s.set(cur, ""); continue; }
    if (cur) s.set(cur, s.get(cur)! + line + "\n");
  }
  return s;
}

const walk = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => !f.startsWith(".")).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".md") ? [p] : []; }) : []);

export function loadWiki(dir = WIKI_DIR): { pages: Page[]; errors: string[] } {
  const pages: Page[] = [];
  const errors: string[] = [];
  for (const path of walk(dir)) {
    const rel = relative(dir, path).replace(/\\/g, "/");
    if (rel === "index.md" || rel === "log.md") continue;
    // views/ は道具が作る一覧（人が読むため）。正本ではないので、読み込みに含めない
    if (rel.startsWith("views/")) continue;
    const kind: Page["kind"] = rel.startsWith("programs/") ? "program" : rel.startsWith("concepts/targets/") ? "target" : rel.startsWith("concepts/walls/") ? "wall" : rel.startsWith("situations/") ? "situation" : "other";
    const text = readFileSync(path, "utf-8").replace(/\r\n/g, "\n");
    const fm = parseFrontmatter(text);
    if (!fm) { errors.push(`${rel}: 冒頭の YAML（--- で囲む）がありません`); continue; }
    pages.push({ name: basename(path, ".md"), path, kind, meta: fm.meta, body: fm.body, sections: sectionsOf(fm.body) });
  }
  return { pages, errors };
}

/** 要件の節の行：`- R1 | 年齢 | 15〜49歳 | 単位 1,2` と、その下の `> 引用` */
export function requirementLines(page: Page): { reqs: RequirementLine[]; bad: string[] } {
  const sec = page.sections.get("要件") ?? "";
  const reqs: RequirementLine[] = [];
  const bad: string[] = [];
  sec.split("\n").forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    if (t.startsWith(">")) { reqs.at(-1)?.quotes.push(t.replace(/^>\s?/, "")); return; }
    if (!t.startsWith("- ")) return;
    const m = t.match(/^- (R\d+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*単位\s*([\d,\s、全]+)$/);
    if (!m) { bad.push(t); return; }
    const units = /全/.test(m[4]!) ? [] : m[4]!.split(/[,、\s]+/).filter(Boolean).map(Number);
    reqs.push({ id: m[1]!, wall: m[2]!, condition: m[3]!, units, quotes: [], line: i });
  });
  return { reqs, bad };
}

/** ページの本文の中の、すべての引用（`> ` で始まる行） */
export const quotesOf = (body: string) => body.split("\n").map((l) => l.trim()).filter((l) => l.startsWith(">")).map((l) => l.replace(/^>\s?/, "").trim()).filter(Boolean);

/** 本文の中のリンク */
export const linksOf = (body: string) => [...body.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)].map((m) => m[1]!.trim());

export const asList = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
