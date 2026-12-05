// 整形（design.md 4章 E）：声1件を困りごとごとに分ける。
// TTTC の意見の抽出と違い、要件の判定に要る「共通の事情」と「困りごとのつながり」も一緒に取り出し、
// HyDE・検索・判定には困りごとと事情を組にして渡す（短い1文だけにすると ② 要件の漏れを判定できない）。
import type { Config } from "./config.ts";
import { Llm, Refusal, type CacheBucket } from "./llm.ts";
import type { Sensitivity, Voice, VoiceUnit } from "./types.ts";
import { fill, log, pool } from "./util.ts";

export const SPLIT_SCHEMA = {
  type: "object",
  properties: {
    context: { type: "string" },
    concerns: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          link: { type: "string" },
          policy_relevant: { type: "boolean" },
        },
        required: ["text", "link", "policy_relevant"],
        additionalProperties: false,
      },
    },
  },
  required: ["context", "concerns"],
  additionalProperties: false,
} as const;

/** v2：困りごとごとに、支援を知っているか（awareness）と、すでに求めたか（tried）を、元の声からの引用つきで出す */
export const SPLIT_SCHEMA_V2 = {
  type: "object",
  properties: {
    context: { type: "string" },
    concerns: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          link: { type: "string" },
          policy_relevant: { type: "boolean" },
          awareness: { type: "string", enum: ["unknown_where", "misbelief", "none"] },
          awareness_quote: { type: "string" },
          tried: { type: "string", enum: ["tried_failed", "using", "none"] },
          tried_quote: { type: "string" },
        },
        required: ["text", "link", "policy_relevant", "awareness", "awareness_quote", "tried", "tried_quote"],
        additionalProperties: false,
      },
    },
  },
  required: ["context", "concerns"],
  additionalProperties: false,
} as const;

interface SplitOutput {
  context: string;
  concerns: { text: string; link: string; policy_relevant: boolean; awareness?: VoiceUnit["awareness"]; awareness_quote?: string; tried?: VoiceUnit["tried"]; tried_quote?: string }[];
}

const norm = (s: string) => s.replace(/[\s　、。,.!?！？「」『』…・]/g, "");
/** 引用が原文にあるか（空白と句読点の違いは無視する） */
export const quoted = (quote: string, original: string) => {
  const q = norm(quote);
  return q.length >= 2 && norm(original).includes(q);
};

/** HyDE・判定に渡す文章。困りごと＋事情＋つながり */
export function unitText(u: Pick<VoiceUnit, "text" | "context" | "link">): string {
  return [u.text, u.context ? `（この人の事情: ${u.context}）` : "", u.link ? `（ほかの困りごととのつながり: ${u.link}）` : ""].filter(Boolean).join("\n");
}

export interface SplitResult {
  units: VoiceUnit[];
  /** 分割を拒否された声の id（その声は分けずに1件として扱う） */
  refused: string[];
  /** v2：引用が原文に見つからず、根拠なしとして捨てた数 */
  quoteRejected: number;
}

export async function splitVoices(voices: Voice[], sensitivity: Sensitivity, bucket: CacheBucket, config: Config, llm: Llm): Promise<SplitResult> {
  const v2 = config.split.style === "v2";
  const p = v2 ? config.prompts.splitV2 : config.prompts.split;
  const refused: string[] = [];
  let quoteRejected = 0;
  const per = await pool(voices, config.llm.concurrency, async (v): Promise<VoiceUnit[]> => {
    try {
      const r = await llm.call<SplitOutput>({ stage: "split", prompt: fill(p.text, { ...config.domain, voice: v.text }), schema: (v2 ? SPLIT_SCHEMA_V2 : SPLIT_SCHEMA) as unknown as Record<string, unknown>, sensitivity, bucket, cacheInput: v.text, promptVersion: p.version });
      const cs = r.value.concerns.slice(0, 6).filter((c) => c.text.trim());
      return cs.map((c, i) => {
        const u: VoiceUnit = { id: `${v.id}#${i + 1}`, voiceId: v.id, topic: v.topic, text: c.text.trim(), context: r.value.context.trim(), link: c.link.trim(), policy_relevant: c.policy_relevant };
        if (v2) {
          // 引用が原文に無ければ、根拠なしとして none にする
          const aw = c.awareness && c.awareness !== "none" && quoted(c.awareness_quote ?? "", v.text);
          if (c.awareness && c.awareness !== "none" && !aw) quoteRejected++;
          u.awareness = aw ? c.awareness : "none";
          u.awareness_quote = aw ? c.awareness_quote : "";
          const tr = c.tried && c.tried !== "none" && quoted(c.tried_quote ?? "", v.text);
          if (c.tried && c.tried !== "none" && !tr) quoteRejected++;
          u.tried = tr ? c.tried : "none";
          u.tried_quote = tr ? c.tried_quote : "";
        }
        return u;
      });
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      refused.push(v.id);
      return [{ id: `${v.id}#1`, voiceId: v.id, topic: v.topic, text: v.text, context: "", link: "", policy_relevant: true }];
    }
  }, (n) => n % 50 === 0 && log(`  分割 ${n}/${voices.length}`));
  return { units: per.flat(), refused, quoteRejected };
}
