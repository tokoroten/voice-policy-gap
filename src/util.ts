// 小さな共通部品：ファイル、ハッシュ、並列実行、テンプレート
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function readJson<T>(path: string, fallback?: T): T {
  if (!existsSync(path)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`ファイルがありません: ${path}`);
  }
  return JSON.parse(readFileSync(path, "utf-8")) as T;
}

export function writeJson(path: string, obj: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(obj, null, 1), "utf-8");
}

export function writeF32(path: string, vecs: Float32Array[], dim: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const f = new Float32Array(vecs.length * dim);
  vecs.forEach((v, i) => f.set(v, i * dim));
  writeFileSync(path, Buffer.from(f.buffer));
}

export function readF32(path: string): Float32Array {
  const b = readFileSync(path);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** {name} を埋める。値がない {name} はそのまま残す */
export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k]! : m));
}

/**
 * エージェントへの依頼を書き出したので、答えを待つ（提供者が "agent" のとき。src/agentQueue.ts）。
 * 工程の途中で止めず、同じ工程のほかの依頼も書き出してから止めるため、pool はこれを受けても続ける
 */
export class AgentPending extends Error {
  constructor(public count: number, public dir: string) {
    super(`エージェントへの依頼 ${count}件の答えを待っています（${dir}）`);
    this.name = "AgentPending";
  }
}

/** 同時に limit 件まで実行する。結果は入力と同じ順。AgentPending は全部の項目を回してから、まとめて投げる */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>, onDone?: (n: number) => void): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let done = 0;
  let pending: AgentPending | undefined;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]!, i);
      } catch (e) {
        if (!(e instanceof AgentPending)) throw e;
        pending = new AgentPending((pending?.count ?? 0) + e.count, e.dir);
      }
      onDone?.(++done);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (pending) throw pending;
  return out;
}

export function log(...args: unknown[]): void {
  console.error(...args);
}
