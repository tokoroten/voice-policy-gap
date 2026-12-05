// 逆HyDE（design.md 2章・4章 C）: 制度ごとに「この制度が助けになる相談の声」を作る。
// plain: 素朴な声 / persona: ペルソナごとの声。各ペルソナの2件目以降は holdout として索引から外し、評価に使う。
import type { Config } from "./config.ts";
import { programText } from "./ingest.ts";
import { Llm, Refusal } from "./llm.ts";
import type { Program, SyntheticSet } from "./types.ts";
import { fill, log, pool } from "./util.ts";

export async function reverseHyde(programs: Program[], config: Config, llm: Llm): Promise<Record<string, SyntheticSet>> {
  const rc = config.reverseHyde;
  const personas = rc.personas;
  const plainSchema = { type: "object", properties: { voices: { type: "array", items: { type: "string" } } }, required: ["voices"], additionalProperties: false };
  const personaSchema = {
    type: "object",
    properties: Object.fromEntries(personas.map((p) => [p.id, { type: "array", items: { type: "string" } }])),
    required: personas.map((p) => p.id),
    additionalProperties: false,
  };
  const personasTxt = personas.map((p) => `- ${p.id}: ${p.name}${p.household ? `、${p.household}` : ""} … ${p.style}`).join("\n");
  const vars = (p: Program) => ({ ...config.domain, program: programText(p), count: String(rc.plainCount), per_persona: String(rc.perPersona), personas: personasTxt });
  const pPlain = config.prompts.reverseHydePlain;
  const pPersona = config.prompts.reverseHydePersona;

  const results = await pool(programs, config.llm.concurrency, async (p) => {
    const out: SyntheticSet = { programId: p.id, promptVersion: `${pPlain.version}/${pPersona.version}`, model: config.llm.reverseHyde.model, plain: [], persona: {}, refused: [] };
    // 制度データは公開データ。キャッシュの入力は制度の本文とペルソナの定義
    try {
      const r = await llm.call<{ voices: string[] }>({ stage: "reverseHyde", prompt: fill(pPlain.text, vars(p)), schema: plainSchema, sensitivity: "public", bucket: "shared", cacheInput: `plain\n${programText(p)}\n${rc.plainCount}`, promptVersion: pPlain.version });
      out.plain = r.value.voices.slice(0, rc.plainCount);
      out.model = r.model;
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      out.refused.push(`plain: ${e.message}`);
    }
    try {
      const r = await llm.call<Record<string, string[]>>({ stage: "reverseHyde", prompt: fill(pPersona.text, vars(p)), schema: personaSchema, sensitivity: "public", bucket: "shared", cacheInput: `persona\n${programText(p)}\n${personasTxt}\n${rc.perPersona}`, promptVersion: pPersona.version });
      out.persona = Object.fromEntries(Object.entries(r.value).map(([k, v]) => [k, v.slice(0, rc.perPersona)]));
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      out.refused.push(`persona: ${e.message}`);
    }
    return out;
  }, (n) => n % 10 === 0 && log(`  逆HyDE ${n}/${programs.length}`));
  return Object.fromEntries(results.map((r) => [r.programId, r]));
}
