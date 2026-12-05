// LLM Wiki をチャンクに分け、手元でベクトルにして保存し、声との照合に使う（AGENTS.md 規則 8：埋め込みは手元）。
// チャンクの種類：
//   unit      制度の支援の単位（制度名・あらまし・単位・その単位の要件）。行政の言葉の側
//   example   「こんな相談に対応」（制度のページ）と「こんな言い方で相談される」（場面のページ）の1行。エージェントが書いた話し言葉の例（逆HyDE に当たる）
//   exclusion 「対象外と、別の制度」の1行。外れる人の行き先を探すのに使う
// 保存先：<out>/chunks.jsonl、<out>/vectors.f32、<out>/META.json（モデル、Wiki の版、作った日時）
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Config } from "../../src/config.ts";
import { Embedder } from "../../src/embed.ts";
import { AGENT_DIR, linksOf, loadWiki, requirementLines, type Page } from "./wiki.ts";

export const VECTORS_DIR = join(AGENT_DIR, "policy_wiki_vectors");
export type ChunkKind = "unit" | "example" | "exclusion";
export interface WikiChunk { id: string; kind: ChunkKind; page: string; programs: string[]; unit?: number; text: string; sha: string }
export interface WikiVectors { meta: { model: string; dtype?: string; batchSize?: number; dim: number; wiki: string; wikiHash: string; createdAt: string; counts: Record<string, number> }; chunks: WikiChunk[]; vecs: Float32Array }

/** 埋め込みの設定（測定の道具と同じモデルにそろえる。--config で vpg.*.config.json を指定してもよい） */
export function embeddingConfig(configPath?: string): Config {
  const e = configPath ? (JSON.parse(readFileSync(configPath, "utf-8")) as { embedding: Config["embedding"] }).embedding : { model: "Xenova/bge-m3", dtype: "q8", e5Prefix: false, pooling: "cls" as const };
  return { embedding: e } as unknown as Config;
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const bullets = (sec: string | undefined) => (sec ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).replace(/^[「『]|[」』]$/g, "").trim()).filter(Boolean);
const unlinkText = (s: string, names: Map<string, string>) => s.replace(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, (_, id) => names.get(id.trim()) ?? id.trim());

export function makeChunks(pages: Page[]): WikiChunk[] {
  const programs = pages.filter((p) => p.kind === "program");
  const names = new Map(programs.map((p) => [p.name, String(p.meta.name)]));
  const out: WikiChunk[] = [];
  const push = (c: Omit<WikiChunk, "sha">) => out.push({ ...c, sha: sha(c.text) });
  for (const p of programs) {
    const name = String(p.meta.name);
    const summary = flat(p.sections.get("あらまし") ?? "");
    const { reqs } = requirementLines(p);
    const unitSec = p.sections.get("支援の単位") ?? "";
    const units: { n: number; title: string; lines: string[] }[] = [];
    for (const line of unitSec.split("\n")) {
      const h = line.match(/^### \[(\d+)\]\s*(.+)$/);
      if (h) { units.push({ n: Number(h[1]), title: h[2]!.trim(), lines: [] }); continue; }
      if (units.length && line.trim() && !line.trim().startsWith(">")) units.at(-1)!.lines.push(line.trim().replace(/^- /, ""));
    }
    for (const u of units) {
      const rs = reqs.filter((r) => !r.units.length || r.units.includes(u.n)).map((r) => `${r.condition}（${r.wall}）`);
      push({ id: `${p.name}#u${u.n}`, kind: "unit", page: `programs/${p.name}`, programs: [p.name], unit: u.n, text: unlinkText([`制度: ${name}`, summary && `あらまし: ${summary}`, `支援: ${u.title}。${u.lines.join("。")}`, rs.length ? `要件: ${rs.join(" / ")}` : ""].filter(Boolean).join("\n"), names) });
    }
    bullets(p.sections.get("こんな相談に対応")).forEach((t, i) => push({ id: `${p.name}#e${i + 1}`, kind: "example", page: `programs/${p.name}`, programs: [p.name], text: t }));
    bullets(p.sections.get("対象外と、別の制度")).forEach((t, i) => { if (!/対象外の定めなし/.test(t)) push({ id: `${p.name}#x${i + 1}`, kind: "exclusion", page: `programs/${p.name}`, programs: [p.name], text: unlinkText(`${name}の対象外: ${t}`, names) }); });
  }
  // 場面のページ：話し言葉の例は、その場面に対応する制度すべてに結びつける
  for (const s of pages.filter((p) => p.kind === "situation")) {
    const progs = [...new Set(linksOf(s.sections.get("対応する制度") ?? "").filter((l) => names.has(l)))];
    if (!progs.length) continue;
    bullets(s.sections.get("こんな言い方で相談される")).forEach((t, i) => push({ id: `situation:${s.name}#e${i + 1}`, kind: "example", page: `situations/${s.name}`, programs: progs, text: t }));
  }
  return out;
}

/** Wiki（または版の写し）をベクトルにして保存する。文が変わっていないチャンクは、前のベクトルを使い回す */
export async function buildVectors(wikiDir: string, outDir: string, config: Config): Promise<WikiVectors> {
  const { pages, errors } = loadWiki(wikiDir);
  if (errors.length) throw new Error(errors.join("\n"));
  const chunks = makeChunks(pages);
  const prev = existsSync(join(outDir, "META.json")) ? loadVectors(outDir) : undefined;
  const reuse = new Map<string, Float32Array>();
  const embedder = new Embedder(config);
  // 同じモデル・同じ計算のしかた（dtype、まとめる件数）のときだけ使い回す（量子化は組み合わせで結果が変わるため）
  if (prev && prev.meta.model === config.embedding.model && prev.meta.dtype === config.embedding.dtype && prev.meta.batchSize === embedder.batchSize) prev.chunks.forEach((c, i) => reuse.set(`${c.kind}|${c.sha}`, prev.vecs.subarray(i * prev.meta.dim, (i + 1) * prev.meta.dim)));
  const todo = chunks.filter((c) => !reuse.has(`${c.kind}|${c.sha}`));
  // 単位と対象外は制度の文（passage）、例は声と同じ側（query）として埋め込む（e5 系の前置きのため。bge-m3 では同じ）
  const fresh = new Map<string, Float32Array>();
  for (const kind of ["unit", "exclusion", "example"] as const) {
    const xs = todo.filter((c) => c.kind === kind);
    if (!xs.length) continue;
    const vs = await embedder.embed(xs.map((c) => c.text), kind === "example" ? "voice" : "program", `Wiki の${kind}`);
    xs.forEach((c, i) => fresh.set(`${c.kind}|${c.sha}`, vs[i]!));
  }
  const dim = (fresh.values().next().value as Float32Array | undefined)?.length ?? prev?.meta.dim ?? 0;
  const vecs = new Float32Array(chunks.length * dim);
  chunks.forEach((c, i) => vecs.set((fresh.get(`${c.kind}|${c.sha}`) ?? reuse.get(`${c.kind}|${c.sha}`))!, i * dim));
  const wikiHash = sha(chunks.map((c) => `${c.id}|${c.sha}`).join("\n"));
  const counts = Object.fromEntries((["unit", "example", "exclusion"] as const).map((k) => [k, chunks.filter((c) => c.kind === k).length]));
  const meta = { model: config.embedding.model, dtype: config.embedding.dtype, batchSize: embedder.batchSize, dim, wiki: wikiDir, wikiHash, createdAt: new Date().toISOString(), counts, reused: chunks.length - todo.length };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "chunks.jsonl"), chunks.map((c) => JSON.stringify(c)).join("\n") + "\n", "utf-8");
  writeFileSync(join(outDir, "vectors.f32"), Buffer.from(vecs.buffer));
  writeFileSync(join(outDir, "META.json"), JSON.stringify(meta, null, 1), "utf-8");
  return { meta, chunks, vecs };
}

export function loadVectors(dir = VECTORS_DIR): WikiVectors {
  if (!existsSync(join(dir, "META.json"))) throw new Error(`Wiki のベクトルがありません: ${dir}（npx tsx agent/tools/wiki-embed.ts で作る）`);
  const meta = JSON.parse(readFileSync(join(dir, "META.json"), "utf-8")) as WikiVectors["meta"];
  const chunks = readFileSync(join(dir, "chunks.jsonl"), "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as WikiChunk);
  const buf = readFileSync(join(dir, "vectors.f32"));
  return { meta, chunks, vecs: new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4) };
}

/** 版の写しのフォルダ（policy_wiki_snapshots/<版>）に合うベクトルの既定の置き場所 */
export const vectorsDirFor = (wiki: string) => (/policy_wiki_snapshots[\\/][^\\/]+[\\/]?$/.test(resolve(wiki)) ? join(VECTORS_DIR, basename(resolve(wiki))) : VECTORS_DIR);

/**
 * 測定に使う Wiki のベクトルを探す。黙って別の版や空を使わないよう、見つからなければ止める。
 * - dir を指定したら、そこを読む
 * - wiki（実行が使った Wiki の版の写し。run.json の index.wiki.dir）が分かれば、その版から作ったベクトルを探す（policy_wiki_vectors/<版>、なければ直下）。版が合わなければ止める
 * - どちらも無ければ直下を読み、版を確かめられなかったことを note に書く
 */
export function findVectors(o: { dir?: string; wiki?: string }): { v: WikiVectors; dir: string; note?: string } {
  if (o.dir) return { v: loadVectors(o.dir), dir: o.dir };
  if (o.wiki) {
    const want = basename(resolve(o.wiki));
    for (const d of [vectorsDirFor(o.wiki), VECTORS_DIR]) {
      if (!existsSync(join(d, "META.json"))) continue;
      const v = loadVectors(d);
      if (basename(resolve(v.meta.wiki)) === want) return { v, dir: d };
    }
    throw new Error(`この実行の Wiki の版（${want}）から作ったベクトルがありません。npx tsx agent/tools/wiki-embed.ts --wiki ${o.wiki} で作るか、--vectors で場所を指定してください`);
  }
  if (!existsSync(join(VECTORS_DIR, "META.json"))) throw new Error(`Wiki のベクトルの場所が分かりません。--vectors agent/policy_wiki_vectors/<版> で、測定に使った版のベクトルを指定してください（使わないときは --no-wiki-vectors）`);
  return { v: loadVectors(), dir: VECTORS_DIR, note: "実行の記録に Wiki の版が無いので、ベクトルの版が実行と同じかは確かめていません（policy_wiki_vectors/ 直下を使用）" };
}

export interface ProgramHit { program: string; score: number; best: Partial<Record<ChunkKind, { id: string; score: number; text: string }>> }

/**
 * 声のベクトルで Wiki を探す。種類ごとに制度の順位を作り、RRF でまとめる。
 * kinds で使う種類を選べる（unit だけ＝行政の言葉に直接当てる「素」、example を足す＝話し言葉の例を橋にする）
 */
export function searchVectors(v: WikiVectors, q: Float32Array, opt: { kinds?: ChunkKind[]; weights?: Partial<Record<ChunkKind, number>>; k?: number } = {}): ProgramHit[] {
  const kinds = opt.kinds ?? ["unit", "example"];
  const w = { unit: 1, example: 1, exclusion: 0.5, ...opt.weights };
  const { dim } = v.meta;
  const best = new Map<string, ProgramHit["best"]>();
  const perKind = new Map<ChunkKind, Map<string, number>>();
  v.chunks.forEach((c, i) => {
    if (!kinds.includes(c.kind)) return;
    let s = 0;
    const off = i * dim;
    for (let j = 0; j < dim; j++) s += v.vecs[off + j]! * q[j]!;
    const m = perKind.get(c.kind) ?? perKind.set(c.kind, new Map()).get(c.kind)!;
    for (const p of c.programs) {
      if (s > (m.get(p) ?? -Infinity)) m.set(p, s);
      const b = best.get(p) ?? best.set(p, {}).get(p)!;
      if (!b[c.kind] || s > b[c.kind]!.score) b[c.kind] = { id: c.id, score: s, text: c.text };
    }
  });
  const fused = new Map<string, number>();
  for (const [kind, m] of perKind) [...m].sort((a, b) => b[1] - a[1]).forEach(([p], r) => fused.set(p, (fused.get(p) ?? 0) + (w[kind] ?? 1) / (60 + r + 1)));
  return [...fused].sort((a, b) => b[1] - a[1]).slice(0, opt.k ?? 20).map(([program, score]) => ({ program, score, best: best.get(program)! }));
}
