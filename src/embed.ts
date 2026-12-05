// 埋め込み（design.md 6.2）。transformers.js で手元の CPU で計算する。
// プーリングはモデルに合わせる（e5 は mean、bge-m3 は cls）。
// e5 系は、制度の本文と HyDE の案内文に "passage: "、声（実際・架空とも）に "query: " を付ける。
// 再現性：q8 などの量子化モデルは、一緒に計算する文の組み合わせでベクトルが変わる（2026-11-27：同じ文でも類似度 0.989）。
// 量子化モデルは1件ずつ計算する（batchSize の既定は、量子化なら 1、fp32・fp16 なら 32）。fp32 は組み合わせによらず同じになる
import { pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import type { Config } from "./config.ts";
import { log } from "./util.ts";

export type TextKind = "program" | "hyde" | "voice";

export class Embedder {
  private extractor: FeatureExtractionPipeline | null = null;
  dim = 0;
  constructor(private config: Config) {}

  /** まとめて計算する件数。量子化モデルは組み合わせで結果が変わるので 1 */
  get batchSize(): number {
    const e = this.config.embedding as { dtype?: string; batchSize?: number };
    return e.batchSize ?? (/^(fp32|fp16|auto)$/.test(e.dtype ?? "fp32") ? 32 : 1);
  }

  get model() {
    return this.config.embedding.model;
  }

  prefix(kind: TextKind): string {
    if (!this.config.embedding.e5Prefix) return "";
    return kind === "voice" ? "query: " : "passage: ";
  }

  async embed(texts: string[], kind: TextKind, label: string = kind): Promise<Float32Array[]> {
    this.extractor ??= (await pipeline("feature-extraction", this.config.embedding.model, {
      dtype: this.config.embedding.dtype as "q8",
    })) as FeatureExtractionPipeline;
    const out: Float32Array[] = [];
    const p = this.prefix(kind);
    const bs = this.batchSize;
    for (let i = 0; i < texts.length; i += bs) {
      const t = await this.extractor(texts.slice(i, i + bs).map((x) => p + x), { pooling: this.config.embedding.pooling ?? "mean", normalize: true });
      const [n, d] = t.dims as [number, number];
      this.dim = d;
      const data = t.data as Float32Array;
      for (let j = 0; j < n; j++) out.push(data.slice(j * d, (j + 1) * d));
      if (Math.floor(i / bs) % Math.max(1, Math.round(320 / bs)) === 0) log(`  埋め込み ${label} ${Math.min(i + bs, texts.length)}/${texts.length}`);
    }
    return out;
  }
}
