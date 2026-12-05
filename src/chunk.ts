// 制度のチャンキング（design.md 4章 D）。制度の説明を「支援の単位」（メニュー × 対象者）に分け、
// 各単位に文脈（制度名・概要・この部分が何か）を足してベクトルにする。さらに単位ごとに逆HyDE の声を作る。
// - 区切りは LLM が決める。ただし根拠の文は原文からの引用に限り、原文に無い引用は捨てる（作り話の条件を入れない）
// - 要件は番号で単位に割り当てる。要件が、それがかかる支援から切り離されないようにするため
import type { Config } from "./config.ts";
import { Llm, Refusal } from "./llm.ts";
import { quoted } from "./split.ts";
import type { Program, ProgramChunk } from "./types.ts";
import { fill, log, pool } from "./util.ts";

export const CHUNK_SCHEMA = {
  type: "object",
  properties: {
    units: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          context: { type: "string" },
          quotes: { type: "array", items: { type: "string" } },
          requirements: { type: "array", items: { type: "integer" } },
        },
        required: ["title", "context", "quotes", "requirements"],
        additionalProperties: false,
      },
    },
  },
  required: ["units"],
  additionalProperties: false,
} as const;

type RawUnit = { title: string; context: string; quotes: string[]; requirements: number[] };

/** 引用の照合に使う原文（概要・本文・受けられる支援・対象外・要件の原文） */
const sourceText = (p: Program) => [p.summary, p.body, p.benefits, p.exclusions, ...p.requirements.map((r) => r.raw_text)].filter(Boolean).join("\n");

/** 引用の頭に付いた欄の名前（「受けられる支援: 」など）を外す。プロンプトでは欄の名前を付けて見せているため */
const stripLabel = (q: string) => q.replace(/^\s*(名称|概要|本文|受けられる支援|対象外|要件)\s*[:：]\s*/, "");

/** 単位をベクトルにする文章。先頭に文脈（制度名・概要・この部分）を足す */
export function chunkText(p: Program, c: Pick<ProgramChunk, "title" | "context" | "quotes" | "requirements">): string {
  const reqs = c.requirements.map((i) => p.requirements[i]?.raw_text.replace(/\s+/g, " ")).filter(Boolean);
  return [
    `制度: ${p.name}`,
    p.summary ? `制度の概要: ${p.summary}` : "",
    `この部分: ${c.title}。${c.context}`,
    c.quotes.join("\n"),
    reqs.length ? `この部分の要件: ${reqs.join(" / ")}` : "",
  ].filter(Boolean).join("\n");
}

export interface ChunkResult {
  chunks: Record<string, ProgramChunk[]>;
  refused: string[];
  /** 原文に無かったので捨てた引用の数 */
  quoteRejected: number;
  /** 引用がすべて捨てられて、なくなった単位の数 */
  unitDropped: number;
}

export async function chunkPrograms(programs: Program[], config: Config, llm: Llm): Promise<ChunkResult> {
  const pr = config.prompts.chunk;
  if (!pr) throw new Error("制度のチャンキングには prompts.chunk が要ります");
  let quoteRejected = 0, unitDropped = 0;
  const refused: string[] = [];
  const out: Record<string, ProgramChunk[]> = {};
  await pool(programs, config.llm.concurrency, async (p) => {
    const requirements = p.requirements.map((r, i) => `${i + 1}. ${r.raw_text.replace(/\s+/g, " ")}`).join("\n") || "（なし）";
    const vars = { ...config.domain, name: p.name, summary: p.summary ?? "", body: p.body ?? "", benefits: p.benefits ?? "", exclusions: p.exclusions ?? "", requirements };
    let units: RawUnit[];
    try {
      // 制度は公開データ。キャッシュの入力は制度の中身
      const r = await llm.call<{ units: RawUnit[] }>({ stage: "chunk", prompt: fill(pr.text, vars), schema: CHUNK_SCHEMA, sensitivity: "public", bucket: "shared", cacheInput: JSON.stringify(vars), promptVersion: pr.version });
      units = r.value.units;
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      refused.push(p.id);
      return;
    }
    const src = sourceText(p);
    const chunks: ProgramChunk[] = [];
    for (const u of units) {
      const qs = u.quotes.map(stripLabel).filter((q) => q.trim() && quoted(q, src));
      quoteRejected += u.quotes.length - qs.length;
      if (!qs.length) { unitDropped++; continue; }
      const reqs = [...new Set(u.requirements.map((n) => n - 1).filter((i) => i >= 0 && i < p.requirements.length))].sort((a, b) => a - b);
      chunks.push({ programId: p.id, index: chunks.length, title: u.title, context: u.context, quotes: qs, requirements: reqs });
    }
    out[p.id] = chunks;
  }, (n) => n % 10 === 0 && log(`  チャンキング ${n}/${programs.length}`));
  return { chunks: out, refused, quoteRejected, unitDropped };
}

/** 単位ごとの逆HyDE（素朴な声）。キーは `${programId}#${index}` */
export async function chunkReverseHyde(programs: Program[], chunks: Record<string, ProgramChunk[]>, count: number, config: Config, llm: Llm): Promise<{ voices: Record<string, string[]>; refused: string[] }> {
  const pr = config.prompts.reverseHydeChunk;
  if (!pr) throw new Error("単位ごとの逆HyDE には prompts.reverseHydeChunk が要ります");
  const schema = { type: "object", properties: { voices: { type: "array", items: { type: "string" } } }, required: ["voices"], additionalProperties: false };
  const byId = new Map(programs.map((p) => [p.id, p]));
  const items = Object.values(chunks).flat();
  const voices: Record<string, string[]> = {};
  const refused: string[] = [];
  await pool(items, config.llm.concurrency, async (c) => {
    const text = chunkText(byId.get(c.programId)!, c);
    const key = `${c.programId}#${c.index}`;
    try {
      const r = await llm.call<{ voices: string[] }>({ stage: "chunk", prompt: fill(pr.text, { ...config.domain, program: text, count: String(count) }), schema, sensitivity: "public", bucket: "shared", cacheInput: `rhyde\n${text}\n${count}`, promptVersion: `rhyde-${pr.version}` });
      voices[key] = r.value.voices.slice(0, count);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      refused.push(key);
    }
  }, (n) => n % 20 === 0 && log(`  単位ごとの逆HyDE ${n}/${items.length}`));
  return { voices, refused };
}
