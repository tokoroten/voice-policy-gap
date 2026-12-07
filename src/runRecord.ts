// 実行の記録（run.json）。同じ結果を作り直せるように、設定・プロンプト・索引・声のファイル・モデル・費用を残す。
// 声の原文は入れない（ファイルの場所とハッシュだけ）。
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config, LlmStageConfig } from "./config.ts";
import type { Llm, StageUsage } from "./llm.ts";
import type { ProgramIndex } from "./programIndex.ts";
import type { VoiceSet } from "./types.ts";
import { sha256 } from "./util.ts";

export interface RunRecord {
  /** 記録の形の版 */
  schema: 2;
  createdAt: string;
  tool: { name: string; version: string; node: string };
  config: {
    path?: string;
    /** 読み込んだ設定（プロンプトの本文を含む）のハッシュ。同じなら同じ手順 */
    sha256: string;
    prompts: Record<string, { version: string; file: string; sha256: string }>;
    models: Record<string, { provider: string; model: string; effort?: string; thinking?: string }>;
    settings: Pick<Config, "split" | "hyde" | "search" | "judge" | "embedding"> & { index?: Config["index"] };
  };
  index: { dir: string; id: string; programs: number; docs: number; units: number; embeddingModel: string; dtype?: string; createdAt: string;
    /** 索引の元にした Wiki の版（wiki-to-programs.ts の wiki-source.json）。funnel・d-clusters が、同じ版のベクトルを探すのに使う */
    wiki?: { dir: string; snapshot?: string } };
  voices: { name: string; file?: string; sha256?: string; count: number; sensitivity: string; publishable: boolean; license?: string; read?: { encoding?: string; columns?: { id?: string; text?: string; topic?: string } } };
  split: boolean;
  /** 固定した入力（困りごと、HyDE）。ファイルの場所とハッシュ。同じなら、分割と HyDE は同じ */
  fixed?: { units?: { file: string; sha256: string }; hyde?: { file: string; sha256: string } };
  searchOnly: boolean;
  /** 提供者が agent の工程の答え（エージェントへの依頼）：答えたエージェントとモデル（--agent-model）、依頼の置き場所、使った答えの数 */
  agent?: { model?: string; queue: string; answers: number };
  /** 判定を繰り返した回の名前（--rep）。同じ入力で判定だけを呼び直した印 */
  rep?: string;
  results: number;
  llm: { calls: number; batch: boolean; usage: Llm["usage"]; byStage: StageUsage[]; costUsd: number | null };
}

const rawHash = (path: string) => (existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12) : "");
const fileHash = (path: string) => (existsSync(path) ? sha256(readFileSync(path).toString("base64")) : "");

/** 索引の ID：中身（文書の並び、制度、単位、ベクトル）のハッシュ。作り直して同じなら同じ ID */
export function indexId(ix: ProgramIndex): string {
  return sha256(["meta.json", "programs.json", "chunks.json", "docs.f32"].map((f) => `${f}:${fileHash(join(ix.dir, f))}`).join("\n")).slice(0, 16);
}

function wikiOf(dir: string): RunRecord["index"]["wiki"] {
  const f = [join(dir, "wiki-source.json"), join(dir, "WIKI.json")].find((p) => existsSync(p));
  if (!f) return undefined;
  const w = JSON.parse(readFileSync(f, "utf-8")) as { wiki?: string; snapshot?: { id?: string } };
  if (!w || Array.isArray(w) || typeof w.wiki !== "string") return undefined;
  return { dir: w.wiki, snapshot: w.snapshot?.id };
}

function toolVersion(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as { version: string }).version;
  } catch {
    return "unknown";
  }
}

export function buildRunRecord(a: {
  config: Config; configPath?: string; ix: ProgramIndex; set: VoiceSet; voicesFile?: string; voicesRead?: { encoding?: string; columns?: { id?: string; text?: string; topic?: string } };
  split: boolean; searchOnly: boolean; results: number; llm: Llm; batch: boolean;
  unitsFile?: string; hydeFile?: string; rep?: string; agent?: RunRecord["agent"];
}): RunRecord {
  const { config, ix, set, llm } = a;
  const cost = llm.costUsd;
  return {
    schema: 2,
    createdAt: new Date().toISOString(),
    tool: { name: "voice-policy-gap", version: toolVersion(), node: process.version },
    config: {
      path: a.configPath,
      sha256: sha256(JSON.stringify(config)),
      prompts: Object.fromEntries(Object.entries(config.prompts).flatMap(([k, v]) => (v ? [[k, { version: v.version, file: v.file, sha256: sha256(v.text).slice(0, 16) }]] : []))),
      models: Object.fromEntries(Object.entries(config.llm).flatMap(([k, v]) => {
        if (!v || typeof v !== "object" || !("model" in v)) return [];
        const s = v as LlmStageConfig;
        return [[k, { provider: s.provider, model: s.model, effort: s.effort, thinking: s.thinking }]];
      })),
      settings: { split: config.split, hyde: config.hyde, search: config.search, judge: config.judge, embedding: config.embedding, index: config.index },
    },
    index: {
      dir: ix.dir,
      id: indexId(ix),
      programs: ix.programs.length,
      docs: ix.meta.docs.length,
      units: Object.values(ix.chunks ?? {}).reduce((s, c) => s + c.length, 0),
      embeddingModel: ix.meta.embeddingModel,
      dtype: ix.meta.dtype,
      createdAt: ix.meta.createdAt,
      wiki: wikiOf(ix.dir),
    },
    voices: { name: set.name, file: a.voicesFile, sha256: a.voicesFile ? fileHash(a.voicesFile).slice(0, 16) : undefined, count: set.voices.length, sensitivity: set.sensitivity, publishable: set.publishable, license: set.license, read: a.voicesRead },
    split: a.split,
    fixed: a.unitsFile || a.hydeFile ? { ...(a.unitsFile ? { units: { file: a.unitsFile, sha256: rawHash(a.unitsFile) } } : {}), ...(a.hydeFile ? { hyde: { file: a.hydeFile, sha256: rawHash(a.hydeFile) } } : {}) } : undefined,
    searchOnly: a.searchOnly,
    rep: a.rep,
    agent: a.agent,
    results: a.results,
    llm: { calls: llm.calls, batch: a.batch, usage: llm.usage, byStage: [...llm.byStage.values()], costUsd: Number.isNaN(cost) ? null : cost },
  };
}
