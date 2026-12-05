// HyDE: 声から「助けになりそうな制度の案内文」を作る。拒否されたら null（その声では HyDE の経路を使わない）。
// mode:
//   single        案内文を1件（試作と同じ）
//   types         支援の種類を変えて count 件
//   types+assume  支援の種類に加え、声に書かれていない事情（年齢・世帯・働き方など）を仮定して変える。
//                 仮定は検索の候補を広げるためだけに使い、判定には渡さない
import type { Config } from "./config.ts";
import { Llm, Refusal, type CacheBucket } from "./llm.ts";
import type { Sensitivity } from "./types.ts";
import { fill, log, pool } from "./util.ts";

export type HydeMode = "single" | "types" | "types+assume";

export interface HydeDoc {
  text: string;
  support_type?: string;
  assumed?: string;
}

const MULTI_SCHEMA = {
  type: "object",
  properties: {
    docs: {
      type: "array",
      items: {
        type: "object",
        properties: { support_type: { type: "string" }, assumed: { type: "string" }, text: { type: "string" } },
        required: ["support_type", "assumed", "text"],
        additionalProperties: false,
      },
    },
  },
  required: ["docs"],
  additionalProperties: false,
} as const;

const ASSUME = `- 相談に書かれていない事情（年齢層、性別、同居している人・世帯、働き方・学校、住まい、病気や障害、お金の状況）は、1件ごとに違う値を仮定してよい。仮定は相談に書かれた事実と矛盾させないこと。性別や年齢の思い込み（例: 子育ての相談なら女性）に寄せず、幅を持たせること
- 書かれた事実は変えないこと
`;

export async function hydeAll(texts: { id: string; text: string }[], sensitivity: Sensitivity, bucket: CacheBucket, config: Config, llm: Llm, label = "HyDE"): Promise<Map<string, HydeDoc[] | null>> {
  const mode = config.hyde.mode;
  const count = config.hyde.count;
  const res = await pool(texts, config.llm.concurrency, async (t): Promise<[string, HydeDoc[] | null]> => {
    try {
      if (mode === "single") {
        const p = config.prompts.hyde;
        const r = await llm.call<string>({ stage: "hyde", prompt: fill(p.text, { ...config.domain, voice: t.text }), sensitivity, bucket, cacheInput: t.text, promptVersion: p.version });
        return [t.id, [{ text: r.value }]];
      }
      const p = config.prompts.hydeMulti;
      const prompt = fill(p.text, { ...config.domain, voice: t.text, count: String(count), assume: mode === "types+assume" ? ASSUME : "" });
      const r = await llm.call<{ docs: HydeDoc[] }>({ stage: "hyde", prompt, schema: MULTI_SCHEMA as unknown as Record<string, unknown>, sensitivity, bucket, cacheInput: `${mode}\n${count}\n${t.text}`, promptVersion: p.version });
      const docs = r.value.docs.filter((d) => d.text.trim()).slice(0, count);
      return [t.id, docs.length ? docs : null];
    } catch (e) {
      if (e instanceof Refusal) return [t.id, null];
      throw e;
    }
  }, (n) => n % 50 === 0 && log(`  ${label} ${n}/${texts.length}`));
  return new Map(res);
}

/** 案内文をまとめて埋め込み、声ごとのベクトルの配列に戻す */
export async function embedHyde(hyde: Map<string, HydeDoc[] | null>, embed: (texts: string[]) => Promise<Float32Array[]>): Promise<Map<string, Float32Array[]>> {
  const flat: { id: string; text: string }[] = [];
  for (const [id, docs] of hyde) for (const d of docs ?? []) flat.push({ id, text: d.text });
  const vecs = await embed(flat.map((x) => x.text));
  const out = new Map<string, Float32Array[]>();
  flat.forEach((x, i) => out.set(x.id, [...(out.get(x.id) ?? []), vecs[i]!]));
  return out;
}
