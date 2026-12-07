// 判定（design.md 6.3 の G）: 候補の制度ごとに、内容が合うか・要件を満たすかを LLM に判定させ、
// 3章の区分は判定から規則で決める（モデルに区分を決めさせない。手順を後から検証できるように）。
import type { Config } from "./config.ts";
import { Llm, Refusal, type CacheBucket } from "./llm.ts";
import type { CandidateJudgment, Category, Program, Sensitivity } from "./types.ts";
import { fill, sha256 } from "./util.ts";

export const JUDGE_SCHEMA = {
  type: "object",
  properties: {
    needs: { type: "string" },
    policy_relevant: { type: "boolean" },
    unaware: { type: "boolean" },
    judgments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          content_fit: { type: "string", enum: ["yes", "partial", "listen_only", "no"] },
          eligibility: { type: "string", enum: ["ok", "ng", "unknown"] },
          failed_requirements: { type: "array", items: { type: "string" } },
          reason: { type: "string" },
        },
        required: ["id", "content_fit", "eligibility", "failed_requirements", "reason"],
        additionalProperties: false,
      },
    },
    unmet_need: { type: "string" },
  },
  required: ["needs", "policy_relevant", "unaware", "judgments", "unmet_need"],
  additionalProperties: false,
} as const;

/** v4：候補の全文（受けられる支援、すべての要件）を渡し、unknown の決め手と、unaware の引用を出させる */
export const JUDGE_SCHEMA_V4 = {
  type: "object",
  properties: {
    needs: { type: "string" },
    policy_relevant: { type: "boolean" },
    unaware: { type: "boolean" },
    unaware_quote: { type: "string" },
    judgments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          content_fit: { type: "string", enum: ["yes", "partial", "listen_only", "no"] },
          eligibility: { type: "string", enum: ["ok", "ng", "unknown"] },
          failed_requirements: { type: "array", items: { type: "string" } },
          deciding: { type: "array", items: { type: "string" } },
          reason: { type: "string" },
        },
        required: ["id", "content_fit", "eligibility", "failed_requirements", "deciding", "reason"],
        additionalProperties: false,
      },
    },
    unmet_need: { type: "string" },
  },
  required: ["needs", "policy_relevant", "unaware", "unaware_quote", "judgments", "unmet_need"],
  additionalProperties: false,
} as const;

/**
 * reasonFirst：候補ごとに、理由（reason）を結論（content_fit、eligibility）より先に書かせる。
 * 構造化出力はスキーマの順に書くので、思考を切ったモデルでも「考えてから決める」順になる。
 * 理由は困りごとの中心（needs）との対応と、要件の当てはめを短く書かせる
 */
export const JUDGE_SCHEMA_V4_REASON_FIRST = {
  ...JUDGE_SCHEMA_V4,
  properties: {
    ...JUDGE_SCHEMA_V4.properties,
    judgments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          reason: { type: "string" },
          content_fit: { type: "string", enum: ["yes", "partial", "listen_only", "no"] },
          eligibility: { type: "string", enum: ["ok", "ng", "unknown"] },
          failed_requirements: { type: "array", items: { type: "string" } },
          deciding: { type: "array", items: { type: "string" } },
        },
        required: ["id", "reason", "content_fit", "eligibility", "failed_requirements", "deciding"],
        additionalProperties: false,
      },
    },
  },
} as const;

const REASON_FIRST_NOTE = "\n\n（出力の注意）judgments の各候補では、先に reason に「needs のどこを、どんな支援で満たすか」と「要件の当てはめ（書かれた事実で満たす・外れる・決められない）」を1〜2文で書き、そのあとで content_fit と eligibility を決めること。\n";

export interface JudgeOutput {
  needs: string;
  policy_relevant: boolean;
  unaware: boolean;
  judgments: CandidateJudgment[];
  unmet_need: string;
  unaware_quote?: string;
}

/** v4 の候補の文章：本文・受けられる支援・すべての要件を省略せずに渡す */
export function candidateTextFull(p: Program): string {
  const reqs = p.requirements.map((r) => `    - ${r.raw_text.replace(/\s+/g, " ").slice(0, 300)}`).join("\n");
  return [
    `- id: ${p.id}`,
    `  名称: ${p.name}（${p.kind ?? ""}）`,
    `  内容: ${[p.summary, p.body].filter(Boolean).join(" ")}`,
    p.benefits ? `  受けられる支援: ${p.benefits}` : "",
    `  要件:\n${reqs || "    - （特になし）"}`,
    p.exclusions ? `  対象外: ${p.exclusions}` : "",
  ].filter(Boolean).join("\n");
}

/**
 * 支援の単位ごとに分けた候補の文章（judge.candidates: "units"）。要件を、それがかかる単位の下に置く。
 * 単位が無い制度は candidateTextFull と同じ
 */
export function candidateTextUnits(p: Program): string {
  if (!p.units?.length) return candidateTextFull(p);
  const req = (i: number) => p.requirements[i]!.raw_text.replace(/\s+/g, " ").slice(0, 300);
  const used = new Set(p.units.flatMap((u) => u.requirements));
  const units = p.units.map((u, k) => [
    `    [${k + 1}] ${u.title}：${u.context}`,
    `        根拠: ${u.quotes.join(" ")}`,
    `        この単位の要件:${u.requirements.length ? "" : " （特になし）"}`,
    ...u.requirements.map((i) => `          - ${req(i)}`),
  ].join("\n")).join("\n");
  const rest = p.requirements.map((_, i) => i).filter((i) => !used.has(i));
  return [
    `- id: ${p.id}`,
    `  名称: ${p.name}（${p.kind ?? ""}）`,
    p.summary ? `  概要: ${p.summary}` : "",
    `  支援の単位:\n${units}`,
    rest.length ? `  どの単位にかかるか不明な要件:\n${rest.map((i) => `    - ${req(i)}`).join("\n")}` : "",
    p.exclusions ? `  対象外: ${p.exclusions}` : "",
  ].filter(Boolean).join("\n");
}

/**
 * 短い一覧の1行（候補直渡しのときに、ほかの制度との対比に使う。LLM を使わずに作る）。
 * 誰に・何を（概要）と、誰が対象外か（対象外の欄）だけを載せる
 */
export function candidateTextShort(p: Program): string {
  const cut = (s: string | undefined, n: number) => { const t = (s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
  const units = p.units?.length ? `／支援: ${p.units.map((u) => u.title).join("・")}` : "";
  return `- ${p.id}｜${p.name}｜${cut(p.summary ?? p.body, 110)}${units}${p.exclusions ? `｜対象外: ${cut(p.exclusions, 110)}` : ""}`;
}

const norm = (s: string) => s.replace(/[\s　、。,.!?！？「」『』]/g, "");

export function candidateText(p: Program): string {
  const reqs = p.requirements.slice(0, 8).map((r) => `    - ${r.raw_text}`).join("\n");
  const body = [p.summary, p.body].filter(Boolean).join("\n").slice(0, 350);
  return `- id: ${p.id}\n  名称: ${p.name}\n  内容: ${body}\n  要件:\n${reqs}${p.exclusions ? `\n  対象外: ${p.exclusions}` : ""}`;
}

/** 3章の区分を、候補ごとの判定から規則で決める */
export function categorize(j: Pick<JudgeOutput, "judgments" | "policy_relevant" | "unaware">): Category {
  const js = j.judgments;
  const yes = js.filter((x) => x.content_fit === "yes");
  const specific = js.filter((x) => x.content_fit === "yes" || x.content_fit === "partial");
  if (!j.policy_relevant && !yes.length) return "対象外（私的な悩み）";
  if (yes.some((x) => x.eligibility === "ok")) return j.unaware ? "③" : "該当";
  if (yes.some((x) => x.eligibility === "unknown")) return "該当（要件不明）";
  // 中身のある制度が内容としては合うのに、すべて要件で外れる
  if (specific.some((x) => x.eligibility === "ng") && !specific.some((x) => x.eligibility === "ok")) return "②";
  if (specific.some((x) => x.eligibility === "ok" || x.eligibility === "unknown")) return "一部該当";
  if (js.some((x) => x.content_fit === "listen_only")) return "①（話を聞く窓口のみ）";
  return "①";
}

/** 判定が漏れ（① ②）になりそうなら、候補を広げて判定し直す（design.md 6.1） */
export const needsResearch = (c: Category) => c.startsWith("①") || c === "②";

/** 制度の一覧（v5 の固定の前置き）。id の順に並べ、毎回同じ文章にする（プロンプトキャッシュが効くように） */
const catalogCache = new WeakMap<Program[], Map<string, string>>();
export function catalogText(programs: Program[], mode: "full" | "units" | "short" = "full"): string {
  let m = catalogCache.get(programs);
  if (!m) catalogCache.set(programs, (m = new Map()));
  let t = m.get(mode);
  if (!t) {
    t = [...programs].sort((a, b) => a.id.localeCompare(b.id)).map(mode === "units" ? candidateTextUnits : mode === "short" ? candidateTextShort : candidateTextFull).join(mode === "short" ? "\n" : "\n\n");
    m.set(mode, t);
  }
  return t;
}

/**
 * 候補を1回で判定する。
 * - v3 / v3full / v4：候補の文章をプロンプトに入れる（judge.candidates で short / full を選べる）
 * - v5：判定の指示と制度の一覧（catalog）を固定の前置きにしてプロンプトキャッシュに載せ、候補は id だけ渡す
 */
export async function judgeOnce(voiceText: string, candidates: Program[], sensitivity: Sensitivity, bucket: CacheBucket, config: Config, llm: Llm, catalog?: Program[]): Promise<{ out: JudgeOutput; model: string }> {
  const p = config.prompts.judge;
  const style = config.judge.style;
  const v4 = style === "v4" || style === "v5";
  let prompt: string, system: string | undefined, cacheInput: string;
  let version = p.version;
  if (style === "v5" && useCatalog(config, catalog)) {
    const [sysT, userT] = splitPrompt(p.text, p.file);
    system = fill(sysT, { ...config.domain, catalog: catalogText(catalog!, config.judge.candidates === "units" ? "units" : "full") });
    prompt = fill(userT, { voice: voiceText, candidates: candidates.map((c) => `- ${c.id}（${c.name}）`).join("\n") });
    // 制度の一覧の中身は system に入るので、キャッシュのキーにも自動で入る（llm.ts）
    cacheInput = `${voiceText}\n${candidates.map((c) => c.id).join(",")}`;
  } else if (style === "v5") {
    // 候補直渡し：判定の指示だけを固定の前置きにし、候補の文章（単位と要件）を毎回の入力に入れる。制度がいくら増えても使える
    const d = config.prompts.judgeDirect;
    if (!d) throw new Error("制度の一覧を前置きに載せないときは prompts.judgeDirect が要ります");
    const [sysT, userT] = splitPrompt(d.text, d.file);
    const ctext = candidates.map(config.judge.candidates === "short" ? candidateText : config.judge.candidates === "full" ? candidateTextFull : candidateTextUnits).join("\n");
    // プロンプトに {catalog} があれば、短い一覧（ほかの制度との対比用）を前置きに載せる
    system = fill(sysT, { ...config.domain, ...(catalog ? { catalog: catalogText(catalog, "short") } : {}) });
    prompt = fill(userT, { voice: voiceText, candidates: ctext });
    cacheInput = `${voiceText}\n${sha256(ctext)}`;
    version = d.version;
  } else {
    const full = config.judge.candidates ? config.judge.candidates !== "short" : v4 || style === "v3full";
    const ctext = candidates.map(config.judge.candidates === "units" ? candidateTextUnits : full ? candidateTextFull : candidateText);
    prompt = fill(p.text, { ...config.domain, voice: voiceText, candidates: ctext.join("\n") });
    // 制度の内容が変わったら判定し直すように、候補の文章そのものをキーに入れる（v3 は id だけ。以前のキャッシュとの互換のため）
    cacheInput = full || v4 ? `${voiceText}\n${sha256(ctext.join("\n"))}` : `${voiceText}\n${candidates.map((c) => c.id).join(",")}`;
  }
  const rf = v4 && !!config.judge.reasonFirst;
  if (rf) prompt += REASON_FIRST_NOTE;
  const schema = rf ? JUDGE_SCHEMA_V4_REASON_FIRST : v4 ? JUDGE_SCHEMA_V4 : JUDGE_SCHEMA;
  // スキーマが変わると出力も変わるので、理由を先に書かせるときは版を分ける
  const r = await llm.call<JudgeOutput>({ stage: "judge", prompt, system, schema: schema as unknown as Record<string, unknown>, sensitivity, bucket, cacheInput, promptVersion: version + (rf ? "#rf" : "") });
  r.value = structuredClone(r.value);
  // unaware は、引用が困りごとの文章に本当にあるときだけ認める
  if (v4 && r.value.unaware) {
    const q = norm(r.value.unaware_quote ?? "");
    if (!q || !norm(voiceText).includes(q)) r.value.unaware = false;
  }
  // 候補にない id を返したら捨てる（でっち上げの制度を混ぜない）。同じ id が2回あれば最初だけ
  const ids = new Set(candidates.map((c) => c.id));
  const seen = new Set<string>();
  r.value.judgments = r.value.judgments.filter((x) => ids.has(x.id) && !seen.has(x.id) && (seen.add(x.id), true));
  return { out: r.value, model: r.model };
}

export { Refusal };

const splitPrompt = (text: string, file: string): [string, string] => {
  // Windows で取り出すと改行が CRLF になることがある（Git の autocrlf など）。どちらでも区切れるようにする
  const [s, u] = text.replace(/\r\n/g, "\n").split("<<<USER>>>\n");
  if (u === undefined) throw new Error(`判定のプロンプトに <<<USER>>> の区切りがありません: ${file}`);
  return [s!, u];
};

/** トークン数の見積もり（日本語の制度の文章で、1文字 ≒ 0.9 トークン。55制度の一覧 99,339文字が約 89K トークンだった） */
export const estimateTokens = (text: string) => Math.ceil(text.length * 0.9);

/** v5 で制度の一覧を固定の前置きに載せるか（judge.catalog） */
export function useCatalog(config: Config, catalog?: Program[]): boolean {
  const mode = config.judge.catalog ?? "always";
  if (mode === "never") return false;
  if (!catalog) {
    if (mode === "always") throw new Error("判定 v5 には制度の一覧（catalog）が要ります");
    return false;
  }
  if (mode === "always") return true;
  return estimateTokens(catalogText(catalog, config.judge.candidates === "units" ? "units" : "full")) <= (config.judge.catalogMaxTokens ?? 96_000);
}

/** 候補を batch 件ずつに分けて判定し、まとめる（判定に渡す件数を増やすとき、1回の判定に詰め込みすぎないように） */
export async function judgeBatched(voiceText: string, candidates: Program[], sensitivity: Sensitivity, bucket: CacheBucket, config: Config, llm: Llm, catalog?: Program[]): Promise<{ out: JudgeOutput; model: string }> {
  if (config.judge.screen && config.judge.style === "v5" && !useCatalog(config, catalog)) return screenThenJudge(voiceText, candidates, sensitivity, bucket, config, llm, catalog);
  return judgeChunks(voiceText, candidates, sensitivity, bucket, config, llm, catalog);
}

export const SCREEN_SCHEMA = {
  type: "object",
  properties: {
    needs: { type: "string" },
    policy_relevant: { type: "boolean" },
    judgments: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, content_fit: { type: "string", enum: ["yes", "partial", "listen_only", "no"] } },
        required: ["id", "content_fit"],
        additionalProperties: false,
      },
    },
    unmet_need: { type: "string" },
  },
  required: ["needs", "policy_relevant", "judgments", "unmet_need"],
  additionalProperties: false,
} as const;

/** ふるい分けの結果を残すときの理由（詳しい判定をしていない印） */
export const SCREENED_REASON = "（ふるい分けで内容が合わないと判定。要件は判定していない）";

/**
 * 二段の判定（judge.screen）：短い一覧で内容だけをふるい分け、"no" 以外の候補だけを詳しく（候補直渡しで）判定する。
 * 出力が多いのは理由を書く詳しい判定なので、合わない候補の分を減らせる。"no" の候補は、ふるい分けの結果をそのまま残す
 */
async function screenThenJudge(voiceText: string, candidates: Program[], sensitivity: Sensitivity, bucket: CacheBucket, config: Config, llm: Llm, catalog?: Program[]): Promise<{ out: JudgeOutput; model: string }> {
  const sp = config.prompts.judgeScreen;
  if (!sp) throw new Error("judge.screen には prompts.judgeScreen が要ります");
  if (!catalog) throw new Error("ふるい分けには制度の一覧（catalog）が要ります");
  const [sysT, userT] = splitPrompt(sp.text, sp.file);
  const r = await llm.call<{ needs: string; policy_relevant: boolean; judgments: { id: string; content_fit: CandidateJudgment["content_fit"] }[]; unmet_need: string }>({
    stage: "judge",
    system: fill(sysT, { ...config.domain, catalog: catalogText(catalog, "short") }),
    prompt: fill(userT, { voice: voiceText, candidates: candidates.map((c) => `- ${c.id}（${c.name}）`).join("\n") }),
    schema: SCREEN_SCHEMA as unknown as Record<string, unknown>,
    sensitivity, bucket,
    cacheInput: `${voiceText}\n${candidates.map((c) => c.id).join(",")}`,
    promptVersion: sp.version,
  });
  // 答えの無い候補は落とさずに詳しく判定する（ふるい分けで制度を失わない）
  const fit = new Map(r.value.judgments.map((j) => [j.id, j.content_fit]));
  const pass = candidates.filter((c) => fit.get(c.id) !== "no");
  const dropped: CandidateJudgment[] = candidates.filter((c) => fit.get(c.id) === "no").map((c) => ({ id: c.id, content_fit: "no", eligibility: "unknown", failed_requirements: [], deciding: [], reason: SCREENED_REASON }));
  if (!pass.length) {
    return { out: { needs: r.value.needs, policy_relevant: r.value.policy_relevant, unaware: false, unaware_quote: "", judgments: dropped, unmet_need: r.value.unmet_need }, model: r.model };
  }
  const d = await judgeChunks(voiceText, pass, sensitivity, bucket, config, llm, catalog);
  return { out: { ...d.out, judgments: [...d.out.judgments, ...dropped] }, model: d.model };
}

async function judgeChunks(voiceText: string, candidates: Program[], sensitivity: Sensitivity, bucket: CacheBucket, config: Config, llm: Llm, catalog?: Program[]): Promise<{ out: JudgeOutput; model: string }> {
  const batch = config.judge.batch ?? 10;
  const chunks: Program[][] = [];
  for (let i = 0; i < candidates.length; i += batch) chunks.push(candidates.slice(i, i + batch));
  const rs = await Promise.all(chunks.map((c) => judgeOnce(voiceText, c, sensitivity, bucket, config, llm, catalog)));
  return { out: mergeJudgments(rs.map((r) => r.out)), model: rs[0]?.model ?? "" };
}

/** 複数回の判定（候補の組ごと）を1つにまとめる */
export function mergeJudgments(outs: JudgeOutput[]): JudgeOutput {
  const first = outs[0]!;
  const judgments = outs.flatMap((o) => o.judgments);
  const anyYes = judgments.some((j) => j.content_fit === "yes");
  return {
    ...first,
    judgments,
    policy_relevant: outs.some((o) => o.policy_relevant),
    unaware: outs.some((o) => o.unaware),
    unaware_quote: outs.find((o) => o.unaware)?.unaware_quote ?? first.unaware_quote,
    // 中心に合う制度が1つでもあれば、足りない支援は無い
    unmet_need: anyYes ? "" : (outs.find((o) => o.unmet_need)?.unmet_need ?? ""),
  };
}
