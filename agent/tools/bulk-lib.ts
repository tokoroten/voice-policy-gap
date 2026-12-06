// クラスタの照合（guide/bulk.md）の共通部分：設定、ファイルの読み書き、乱数、CSV、ベクトル、k-means。
// 現場ごとに違うこと（声のファイルの列、文書、旗、指示の前置き）は、すべて設定ファイル（bulk.config.json）に書く。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { LlmSetting } from "./bulk-batch.ts";
import { assertPrivateOut, REPO_ROOT } from "../../src/privateOut.ts";

// ---------- 設定 ----------
/** 抽出のときに、声ごとに付ける印。bool は 0/1、text は短い言い換え（無ければ null） */
export type Flag = { key: string; label: string; type: "bool" | "text"; criteria: string };
export type Source = {
  name: string;
  file: string;
  format?: "csv" | "jsonl";
  /** CSV の1行目が列名か（既定 true）。false なら columns は列の番号（0 から） */
  header?: boolean;
  columns: { text: string | number; id?: string | number; author?: string | number; date?: string | number };
  /** 標本の id の頭の字（例 "a"）と、番号の桁数 */
  prefix: string;
  pad?: number;
  /** "all"：クレンジング後の全件。{n, perAuthor, strata}：層別の標本 */
  sample?: "all" | { n: number; perAuthor?: number; strata?: "year" | "none" };
};
export type Split = { headings: string[]; from?: string; to?: string; maxChars?: number } | { paragraphs: true; maxChars?: number };
export type Doc = {
  key: string;
  name: string;
  /** レポートの表で使う短い名前 */
  short?: string;
  /** 文書の文字（.txt や .md）。エージェントが原文を読むときにも使う */
  file: string;
  /** 項目の分け方。items を渡したときは使わない */
  split?: Split;
  /** 手で分けた項目の JSON（[{id,title,text,parent?}]）。見出しで分けにくい文書に使う */
  items?: string;
};
export type BackendOpt = { backend?: "batch" | "agent"; model?: string };
export type BulkConfig = {
  name: string;
  /** 途中の結果を書くフォルダ（設定ファイルからの相対）。声を扱うので、配布物の外（../data/local/ など）に置く */
  run: string;
  seed?: number;
  voices: Source[];
  clean?: { minChars?: number; minJapaneseRatio?: number; minUniqueRatio?: number; dropUrl?: boolean };
  extract: BackendOpt & {
    /** 指示の前置き。誰がどこに書いた声か、何のための作業か（現場が書く） */
    context: string;
    /** 守ることの追加（例：書いてはいけない具体） */
    rules?: string[];
    /** 対象外にするものの追加の基準 */
    skip?: string[];
    flags?: Flag[];
    /** 1つの入力ファイルに入れる声の数（既定 50） */
    perFile?: number;
    /** 困りごとの例の形（指示に載せる。現場に合わせる） */
    examples?: string[];
  };
  documents: Doc[];
  /** HyDE・逆HyDE の指示で、照らす文書をどう説明するか（既定は文書の名前を並べる） */
  documentsContext?: string;
  rhyde?: BackendOpt & { n?: number; writer?: string; style?: string };
  cluster?: { k?: number; top?: number; rrf?: number };
  rag?: { context?: string; rules?: string[]; criteria?: { あり?: string; 一部?: string; なし?: string } };
  embedding?: { model?: string; dtype?: string; pooling?: "cls" | "mean" };
  /** LLM の呼び先（anthropic・openai・openai-compatible）。省けば Anthropic。tools/bulk-batch.ts の LlmSetting、guide/bulk.md 4.6.2 */
  llm?: LlmSetting;
  /** 声ごとの照合（tools/bulk-funnel.ts、guide/bulk.md 4.7）。省けば既定 */
  funnel?: {
    cheapModel?: string; strongModel?: string;
    judgePerFile?: number; judgeEffort?: "low" | "medium" | "high"; judgeFormat?: "short" | "full"; exceptMaxRounds?: number; exceptMinSupport?: number; exceptMaxTopics?: number; singlesPerFile?: number; singlesModel?: string; singlesEffort?: "low" | "medium" | "high"; importanceCriteria?: string[]; assignPerFile?: number;
    roundSize?: number; maxRounds?: number;
    minSupport?: number; minShare?: number; mergeOverlap?: number; overlapPenalty?: number; maxTopics?: number;
    summaryN?: number; checkMembers?: number; checkOthers?: number;
  };
};

export type Ctx = { cfg: BulkConfig; cfgFile: string; base: string; run: string; seed: number };

/** 設定ファイルを読む。省けば agent/bulk.config.json（README の案内の場所）、無ければ一番上の bulk.config.json */
export function loadConfig(file?: string): Ctx {
  const cfgFile = file ? resolve(file) : [join(REPO_ROOT, "agent", "bulk.config.json"), join(REPO_ROOT, "bulk.config.json")].find((f) => existsSync(f)) ?? join(REPO_ROOT, "agent", "bulk.config.json");
  if (!existsSync(cfgFile)) throw new Error(`設定ファイルがありません: ${cfgFile}（agent/bulk.config.example.json を写して書く）`);
  const cfg = JSON.parse(readFileSync(cfgFile, "utf8").replace(/^﻿/, "")) as BulkConfig;
  const base = dirname(cfgFile);
  for (const k of ["name", "run", "voices", "extract", "documents"] as const) if (!cfg[k]) throw new Error(`設定に ${k} がありません`);
  const keys = new Set<string>();
  for (const d of cfg.documents) {
    if (!/^[a-z][a-z0-9_]*$/.test(d.key)) throw new Error(`文書の key は英小文字・数字・_ で: ${d.key}`);
    if (keys.has(d.key)) throw new Error(`文書の key が重なっています: ${d.key}`);
    keys.add(d.key);
  }
  for (const f of cfg.extract.flags ?? []) if (!/^[a-z][a-z0-9_]*$/.test(f.key) || ["sid", "skip", "units"].includes(f.key)) throw new Error(`旗の key が使えません: ${f.key}`);
  const run = abs(base, cfg.run);
  assertPrivateOut(run, "設定の run（途中の結果の置き場所）", `設定ファイルが agent/ にあるなら "run": "../data/local/bulk/${cfg.name}"`);
  return { cfg, cfgFile, base, run, seed: cfg.seed ?? 20261202 };
}
export const abs = (base: string, p: string) => (isAbsolute(p) ? p : resolve(base, p));
export const docShort = (d: Doc) => d.short ?? d.name;
export const flagsOf = (cfg: BulkConfig) => cfg.extract.flags ?? [];

// ---------- ファイル ----------
export const ensureDir = (p: string) => (mkdirSync(p, { recursive: true }), p);
export const readJson = <T = unknown>(p: string): T => JSON.parse(readFileSync(p, "utf8").replace(/^﻿/, "")) as T;
export const writeJson = (p: string, v: unknown, pretty = true) => (ensureDir(dirname(p)), writeFileSync(p, JSON.stringify(v, null, pretty ? 1 : undefined)));
export const readJsonl = <T = unknown>(p: string): T[] => readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as T);
export const writeJsonl = (p: string, rows: unknown[]) => (ensureDir(dirname(p)), writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "")));
export const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex").slice(0, 16);
export const pad = (n: number, w: number) => String(n).padStart(w, "0");

/** 実行の記録（record.jsonl）に1行足す。声の中身は書かない */
export function record(ctx: Ctx, step: string, info: Record<string, unknown>) {
  ensureDir(ctx.run);
  appendFileSync(join(ctx.run, "record.jsonl"), JSON.stringify({ at: new Date().toISOString(), step, config: sha(readFileSync(ctx.cfgFile)), ...info }) + "\n");
}

// ---------- 乱数（種を固定。同じ入力から同じ標本・クラスタが出る） ----------
export function makeRand(seed: number) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

// ---------- CSV（改行を含む欄に対応） ----------
export function parseCsv(txt: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], f = "", q = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (q) { if (c === '"') { if (txt[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f.replace(/\r$/, "")); out.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f || row.length) { row.push(f.replace(/\r$/, "")); out.push(row); }
  return out;
}

// ---------- ベクトル ----------
export type Vecs = { dim: number; keys: string[]; get: (k: string) => Float32Array | undefined; at: (i: number) => Float32Array };
export function loadVecs(prefix: string): Vecs {
  const { dim, keys } = readJson<{ dim: number; keys: string[] }>(prefix + ".keys.json");
  const b = readFileSync(prefix + ".f32");
  const f = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  const idx = new Map(keys.map((k, i) => [k, i]));
  const at = (i: number) => f.subarray(i * dim, (i + 1) * dim);
  return { dim, keys, at, get: (k) => { const i = idx.get(k); return i === undefined ? undefined : at(i); } };
}
export const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };

/** k-means（k-means++、コサイン＝正規化済みの内積、種を固定）。割り当てと中心を返す */
export function kmeans(X: Float32Array[], K: number, rand: () => number, maxIter = 40) {
  const dim = X[0]!.length;
  const C: Float32Array[] = [X[Math.floor(rand() * X.length)]!.slice()];
  const dist = new Float64Array(X.length).fill(Infinity);
  while (C.length < K) {
    let tot = 0;
    for (let i = 0; i < X.length; i++) { const dd = 1 - dot(X[i]!, C[C.length - 1]!); if (dd < dist[i]!) dist[i] = dd; tot += dist[i]! * dist[i]!; }
    let r = rand() * tot, j = 0;
    for (; j < X.length - 1; j++) { r -= dist[j]! * dist[j]!; if (r <= 0) break; }
    C.push(X[j]!.slice());
  }
  const asg = new Int32Array(X.length);
  for (let it = 0; it < maxIter; it++) {
    let moved = 0;
    for (let i = 0; i < X.length; i++) {
      let best = 0, bs = -2;
      for (let c = 0; c < K; c++) { const s = dot(X[i]!, C[c]!); if (s > bs) { bs = s; best = c; } }
      if (asg[i] !== best) { moved++; asg[i] = best; }
    }
    for (let c = 0; c < K; c++) {
      const v = new Float64Array(dim); let n = 0;
      for (let i = 0; i < X.length; i++) if (asg[i] === c) { n++; for (let d = 0; d < dim; d++) v[d]! += X[i]![d]!; }
      if (!n) continue;
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
      C[c] = Float32Array.from(v, (x) => x / norm);
    }
    if (moved === 0) break;
  }
  return { asg, C };
}

/** 文の写し：困りごとの文と原文に、n 字以上の同じ並びがあるか */
export function copies(t: string, src: string, n = 14) {
  for (let k = 0; k + n <= t.length; k++) if (src.includes(t.slice(k, k + n))) return true;
  return false;
}
