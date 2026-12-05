// 検索（design.md 6.1）。各制度は「制度の本文」＋「逆HyDE の声」の複数ベクトルを持ち、
// 制度の点数はその最大コサイン類似度。3通りの検索を RRF で統合する。
import type { FusedHit } from "./types.ts";

/** chunk: 制度の支援の単位（文脈つき） / chunk_plain: 単位ごとの逆HyDE の声 */
export type DocKind = "program" | "plain" | "persona" | "chunk" | "chunk_plain";

export interface IndexDoc {
  pid: string;
  kind: DocKind;
  persona?: string;
  chunk?: number;
}

export const ROUTES = {
  program: { label: "声 ↔ 制度の本文", q: "voice", kinds: ["program", "chunk"] },
  rhyde: { label: "声 ↔ 逆HyDE の声", q: "voice", kinds: ["plain", "persona", "chunk_plain"] },
  hyde: { label: "HyDE の案内文 ↔ 制度の本文", q: "hyde", kinds: ["program", "chunk"] },
} as const satisfies Record<string, { label: string; q: "voice" | "hyde"; kinds: DocKind[] }>;
export type RouteName = keyof typeof ROUTES;

export const FUSIONS: Record<string, RouteName[]> = {
  program: ["program"],
  rhyde: ["rhyde"],
  hyde: ["hyde"],
  "program+rhyde": ["program", "rhyde"],
  "program+hyde": ["program", "hyde"],
  all: ["program", "rhyde", "hyde"],
};

export interface Ranked {
  pid: string;
  score: number;
  hit: number;
}

export class VectorIndex {
  constructor(public docs: IndexDoc[], public vecs: Float32Array, public dim: number) {
    if (vecs.length !== docs.length * dim) throw new Error("索引のベクトル数と文書数が合いません");
  }

  search(q: Float32Array, kinds: readonly DocKind[]): Ranked[] {
    const ks = new Set(kinds);
    const best = new Map<string, Ranked>();
    const { vecs, dim, docs } = this;
    for (let i = 0; i < docs.length; i++) {
      const d = docs[i]!;
      if (!ks.has(d.kind)) continue;
      let s = 0;
      const off = i * dim;
      for (let j = 0; j < dim; j++) s += vecs[off + j]! * q[j]!;
      const cur = best.get(d.pid);
      if (!cur || s > cur.score) best.set(d.pid, { pid: d.pid, score: s, hit: i });
    }
    return [...best.values()].sort((a, b) => b.score - a.score);
  }

  /** 複数の問い合わせのベクトル。max: 制度ごとに最も高い類似度を取る / mean: ベクトルを平均してから検索する（HyDE の論文の方式） */
  searchMany(qs: Float32Array[], kinds: readonly DocKind[], combine: "max" | "mean" = "max"): Ranked[] {
    if (qs.length === 1) return this.search(qs[0]!, kinds);
    if (combine === "mean") {
      const m = new Float32Array(this.dim);
      for (const q of qs) for (let j = 0; j < this.dim; j++) m[j]! += q[j]!;
      const norm = Math.hypot(...m) || 1;
      for (let j = 0; j < this.dim; j++) m[j]! /= norm;
      return this.search(m, kinds);
    }
    const best = new Map<string, Ranked>();
    for (const q of qs) for (const r of this.search(q, kinds)) {
      const cur = best.get(r.pid);
      if (!cur || r.score > cur.score) best.set(r.pid, r);
    }
    return [...best.values()].sort((a, b) => b.score - a.score);
  }

  /** 経路ごとのランキング。hyde が空（拒否された）ならその経路を飛ばす */
  searchRoutes(q: { voice: Float32Array; hyde: Float32Array | Float32Array[] | null }, combine: "max" | "mean" = "max"): Partial<Record<RouteName, Ranked[]>> {
    const out: Partial<Record<RouteName, Ranked[]>> = {};
    for (const [name, r] of Object.entries(ROUTES) as [RouteName, (typeof ROUTES)[RouteName]][]) {
      const v = q[r.q];
      const vs = !v ? [] : Array.isArray(v) ? v : [v];
      if (vs.length) out[name] = this.searchMany(vs, r.kinds, combine);
    }
    return out;
  }
}

/** RRF（逆順位融合）。使える経路だけで融合する */
export function rrf(rankings: Partial<Record<RouteName, Ranked[]>>, routes: RouteName[], k = 60, weights: Partial<Record<RouteName, number>> = {}): FusedHit[] {
  const fused = new Map<string, FusedHit>();
  for (const name of routes) {
    const w = weights[name] ?? 1;
    rankings[name]?.forEach((r, i) => {
      const f = fused.get(r.pid) ?? { pid: r.pid, rrf: 0, routes: {} };
      f.rrf += w / (k + i + 1);
      f.routes[name] = { rank: i + 1, score: +r.score.toFixed(4) };
      fused.set(r.pid, f);
    });
  }
  return [...fused.values()].sort((a, b) => b.rrf - a.rrf);
}

export function goldRank(ranking: { pid: string }[], gold: string): number {
  const i = ranking.findIndex((x) => x.pid === gold);
  return i < 0 ? Infinity : i + 1;
}

export function metrics(ranks: number[]) {
  const n = ranks.length;
  const at = (k: number) => ranks.filter((r) => r <= k).length / n;
  return { n, r1: at(1), r3: at(3), r5: at(5), r10: at(10), mrr: ranks.reduce((s, r) => s + 1 / r, 0) / n };
}

export function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo]! + (s[Math.min(lo + 1, s.length - 1)]! - s[lo]!) * (pos - lo);
}
