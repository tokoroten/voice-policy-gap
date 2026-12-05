// 制度の索引：制度 ＋ 逆HyDE の声をベクトル化して保存する（design.md 4章 D）。
// 索引のフォルダは公開できる（国の制度と、そこから作った架空の声だけを含む）。
//   programs.json   制度
//   synthetic.json  逆HyDE の声（holdout を含む）
//   docs.f32 / meta.json  検索用のベクトルと、その並び
import { join } from "node:path";
import type { Config } from "./config.ts";
import { Embedder } from "./embed.ts";
import { programText } from "./ingest.ts";
import { type IndexDoc, VectorIndex } from "./search.ts";
import { chunkText } from "./chunk.ts";
import type { Program, ProgramChunk, SyntheticSet } from "./types.ts";
import { existsSync } from "node:fs";
import { readF32, readJson, writeF32, writeJson } from "./util.ts";

export interface IndexMeta {
  embeddingModel: string;
  dtype: string;
  dim: number;
  createdAt: string;
  programs: number;
  docs: IndexDoc[];
}

export interface HoldoutItem {
  id: string;
  gold: string;
  persona: string;
  text: string;
}

export interface ProgramIndex {
  dir: string;
  meta: IndexMeta;
  programs: Program[];
  byId: Map<string, Program>;
  synthetic: Record<string, SyntheticSet>;
  /** 支援の単位（チャンキングした索引だけ）。chunks.json */
  chunks?: Record<string, ProgramChunk[]>;
  index: VectorIndex;
}

/** 索引に足す、チャンキングの結果（chunk.ts） */
export interface ChunkExtras {
  chunks: Record<string, ProgramChunk[]>;
  /** 単位ごとの逆HyDE の声。キーは `${programId}#${index}` */
  voices: Record<string, string[]>;
  /** 制度の本文を 700字で切らない */
  fullText: boolean;
}

/** 索引に入れる文書。各ペルソナの1件目だけを入れ、2件目以降は holdout にする */
export function indexDocs(programs: Program[], synthetic: Record<string, SyntheticSet>, extras?: ChunkExtras): { doc: IndexDoc; text: string; kind: "program" | "voice" }[] {
  const out: { doc: IndexDoc; text: string; kind: "program" | "voice" }[] = [];
  for (const p of programs) {
    out.push({ doc: { pid: p.id, kind: "program" }, text: extras?.fullText ? programText(p, Infinity) : programText(p), kind: "program" });
    for (const c of extras?.chunks[p.id] ?? []) {
      out.push({ doc: { pid: p.id, kind: "chunk", chunk: c.index }, text: chunkText(p, c), kind: "program" });
      for (const t of extras?.voices[`${p.id}#${c.index}`] ?? []) out.push({ doc: { pid: p.id, kind: "chunk_plain", chunk: c.index }, text: t, kind: "voice" });
    }
    const s = synthetic[p.id];
    if (!s) throw new Error(`逆HyDE の声がありません: ${p.id}`);
    for (const t of s.plain) out.push({ doc: { pid: p.id, kind: "plain" }, text: t, kind: "voice" });
    for (const [persona, vs] of Object.entries(s.persona))
      if (vs[0]) out.push({ doc: { pid: p.id, kind: "persona", persona }, text: vs[0], kind: "voice" });
  }
  return out;
}

export function holdout(programs: Program[], synthetic: Record<string, SyntheticSet>): HoldoutItem[] {
  const out: HoldoutItem[] = [];
  for (const p of programs)
    for (const [persona, vs] of Object.entries(synthetic[p.id]?.persona ?? {}))
      vs.slice(1).forEach((t, j) => out.push({ id: `${p.id}#${persona}${j ? `#${j + 1}` : ""}`, gold: p.id, persona, text: t }));
  return out;
}

export async function buildIndex(dir: string, programs: Program[], synthetic: Record<string, SyntheticSet>, config: Config, embedder: Embedder, extras?: ChunkExtras): Promise<ProgramIndex> {
  const items = indexDocs(programs, synthetic, extras);
  // 制度の本文と声とで接頭辞が違うので、種類ごとにまとめて計算して元の順に戻す
  const vecs = new Array<Float32Array>(items.length);
  for (const kind of ["program", "voice"] as const) {
    const idx = items.flatMap((it, i) => (it.kind === kind ? [i] : []));
    const v = await embedder.embed(idx.map((i) => items[i]!.text), kind, kind === "program" ? "制度" : "逆HyDE の声");
    idx.forEach((i, j) => (vecs[i] = v[j]!));
  }
  const meta: IndexMeta = { embeddingModel: config.embedding.model, dtype: config.embedding.dtype, dim: embedder.dim, createdAt: new Date().toISOString(), programs: programs.length, docs: items.map((x) => x.doc) };
  writeJson(join(dir, "programs.json"), programs);
  writeJson(join(dir, "synthetic.json"), synthetic);
  writeF32(join(dir, "docs.f32"), vecs, embedder.dim);
  writeJson(join(dir, "meta.json"), meta);
  if (extras) writeJson(join(dir, "chunks.json"), { chunks: extras.chunks, voices: extras.voices, fullText: extras.fullText });
  return loadIndex(dir);
}

export function loadIndex(dir: string): ProgramIndex {
  const meta = readJson<IndexMeta>(join(dir, "meta.json"));
  const programs = readJson<Program[]>(join(dir, "programs.json"));
  const synthetic = readJson<Record<string, SyntheticSet>>(join(dir, "synthetic.json"));
  const index = new VectorIndex(meta.docs, readF32(join(dir, "docs.f32")), meta.dim);
  const cf = join(dir, "chunks.json");
  const chunks = existsSync(cf) ? readJson<{ chunks: Record<string, ProgramChunk[]> }>(cf).chunks : undefined;
  // 判定で「支援の単位ごとの要件」を渡せるように、制度に単位を付ける（programs.json には書かない）
  if (chunks) for (const p of programs) if (chunks[p.id]?.length) p.units = chunks[p.id];
  return { dir, meta, programs, byId: new Map(programs.map((p) => [p.id, p])), synthetic, chunks, index };
}

/** 索引と同じ埋め込みモデルを使っているかを確かめる（違うモデルのベクトルは比べられない） */
export function assertSameModel(ix: ProgramIndex, config: Config) {
  if (ix.meta.embeddingModel !== config.embedding.model || ix.meta.dtype !== config.embedding.dtype)
    throw new Error(`索引の埋め込みモデル（${ix.meta.embeddingModel} ${ix.meta.dtype}）と設定（${config.embedding.model} ${config.embedding.dtype}）が違います。索引を作り直してください`);
}
