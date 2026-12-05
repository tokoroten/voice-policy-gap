// LLM の呼び出し（design.md 9章）。
// - 呼び出しには必ずデータの区分を付け、許可されていないプロバイダには秘匿データを送らない（9.1）
// - 拒否（refusal）は例外 Refusal にする。呼び出し側は「判定不能」として扱い、漏れとは数えない（9.2）
// - 同じ入力の結果はキャッシュし、作り直しの費用をかけない
// - 費用を抑える仕組み：
//   - system（固定の前置き。判定の指示と制度の一覧など）はプロンプトキャッシュに載せる
//   - バッチのモード（Message Batches API、料金が半分）：呼び出しをためて、まとめて送る
import { existsSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import type { Config, LlmStageConfig, ProviderPolicy } from "./config.ts";
import type { Sensitivity } from "./types.ts";
import { callCost, priceOf, promptTokens } from "./pricing.ts";
import { AgentPending, log, readJson, sha256, writeJson } from "./util.ts";
import { agentAnswer, DEFAULT_QUEUE } from "./agentQueue.ts";

export class Refusal extends Error {
  constructor(public category: string | null, explanation?: string) {
    super(`refusal${category ? ` (${category})` : ""}${explanation ? `: ${explanation}` : ""}`);
  }
}

export class ConfidentialBlocked extends Error {}

export class CallLimitExceeded extends Error {}

export interface LlmRequest {
  stage: "reverseHyde" | "split" | "hyde" | "judge" | "chunk";
  prompt: string;
  /** 固定の前置き（呼び出しをまたいで同じ文章）。プロンプトキャッシュに載せる */
  system?: string;
  /** JSON スキーマを渡すと構造化出力にする */
  schema?: Record<string, unknown>;
  sensitivity: Sensitivity;
  /** キャッシュの置き場所。"shared" は公開できる（制度から作ったもの）、"private" は公開しない（声から作ったもの） */
  bucket: CacheBucket;
  /** キャッシュのキーに使う入力（プロンプト全文ではなく、意味のある入力だけ） */
  cacheInput: string;
  promptVersion: string;
}

export interface LlmResult<T> {
  value: T;
  model: string;
  cached: boolean;
}

export type CacheBucket = "shared" | "private";

/** 工程ごとの結果のキャッシュ。公開できるものとできないものを別のフォルダに置く */
export class LlmCache {
  private maps = new Map<string, Record<string, unknown>>();
  private dirty = new Set<string>();
  constructor(private dirs: Record<CacheBucket, string>) {}
  private file(stage: string, s: CacheBucket) {
    return `${this.dirs[s]}/${stage}.json`;
  }
  private map(stage: string, s: CacheBucket) {
    const f = this.file(stage, s);
    if (!this.maps.has(f)) this.maps.set(f, readJson<Record<string, unknown>>(f, {}));
    return this.maps.get(f)!;
  }
  static key(model: string, promptVersion: string, input: string) {
    return sha256(`${model}\n${promptVersion}\n${input}`);
  }
  get(stage: string, s: CacheBucket, key: string): unknown {
    return this.map(stage, s)[key];
  }
  set(stage: string, s: CacheBucket, key: string, value: unknown) {
    this.map(stage, s)[key] = value;
    this.dirty.add(this.file(stage, s));
  }
  flush() {
    // ほかの実行が同じファイルに書いた分を消さないよう、ファイルの今の中身と合わせてから書く（同時に動かしたときの取りこぼしを防ぐ）
    for (const f of this.dirty) writeJson(f, { ...(existsSync(f) ? readJson<Record<string, unknown>>(f) : {}), ...this.maps.get(f) });
    this.dirty.clear();
  }
}

export interface LlmOptions {
  /** Message Batches API で送る（料金が半分。結果が返るまで数分〜最大24時間） */
  batch?: boolean;
  /** バッチ：最後の呼び出しから、この時間（ミリ秒）新しい呼び出しが無ければ送る */
  batchIdleMs?: number;
  /** バッチ：結果を確かめる間隔（ミリ秒） */
  batchPollMs?: number;
  /** 判定を繰り返す回の名前。判定（judge）のキャッシュのキーにだけ入れる。分割と HyDE は固定したまま、判定だけを呼び直す */
  rep?: string;
  /** 提供者が "agent" のときの依頼の置き場所（既定 data/local/agent-queue） */
  agentQueue?: string;
  /** テスト用：API のクライアントを差し替える */
  client?: Anthropic;
  /** テスト用：openai-compatible の fetch を差し替える */
  fetch?: typeof fetch;
}

type Usage = { input: number; output: number; cacheWrite: number; cacheRead: number };
/** 工程 × モデルごとの使用量。longCalls は単価が上がる大きさのプロンプトだった呼び出しの数 */
export type StageUsage = Usage & { stage: string; model: string; calls: number; longCalls: number; costUsd: number; unpricedCalls?: number };
type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Pending = { id: string; params: Params; finish: (msg: Anthropic.Beta.Messages.BetaMessage) => void; fail: (e: unknown) => void };

export class Llm {
  private client: Anthropic | null = null;
  calls = 0;
  /** エージェント（提供者 "agent"）の答えを使った数 */
  agentAnswers = 0;
  /** キャッシュに無かった呼び出しで使ったトークン数。output には思考の分も入る。cacheWrite / cacheRead はプロンプトキャッシュ */
  usage: Usage = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  /** 工程 × モデルごとの使用量と、費用の見積もり（pricing.ts） */
  byStage = new Map<string, StageUsage>();
  private queue: Pending[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  /** 固定の前置きごとに、最初の呼び出し（プロンプトキャッシュを書く）の終わりを待つための約束 */
  private warm = new Map<string, Promise<unknown>>();
  constructor(private config: Config, private cache: LlmCache, private opt: LlmOptions = {}) {}

  private stageConfig(stage: LlmRequest["stage"]): LlmStageConfig {
    const sc = this.config.llm[stage];
    if (!sc) throw new Error(`設定 llm.${stage} がありません`);
    return sc;
  }

  private anthropic(): Anthropic {
    // ANTHROPIC_API_KEY、または ant auth login のプロファイルを SDK が自動で読む
    this.client ??= this.opt.client ?? new Anthropic();
    return this.client;
  }

  async call<T>(req: LlmRequest): Promise<LlmResult<T>> {
    const sc = this.stageConfig(req.stage);
    const policy = this.config.llm.providers[sc.provider] ?? { allowConfidential: false };
    if (req.sensitivity === "confidential" && !policy.allowConfidential)
      throw new ConfidentialBlocked(`秘匿データは ${sc.provider} に送れません（設定 llm.providers.${sc.provider}.allowConfidential）`);

    // 思考を切った結果は別のキーにする（出力が変わるので）。固定の前置きも、変わったら別のキーにする
    const version = req.promptVersion + (sc.thinking === "off" ? "#nothink" : "") + (this.opt.rep && req.stage === "judge" ? `#rep=${this.opt.rep}` : "");
    const key = LlmCache.key(sc.model, version, (req.system ? `${sha256(req.system)}\n` : "") + req.cacheInput);
    const hit = this.cache.get(req.stage, req.bucket, key) as { value: T; model: string } | { refusal: string | null } | undefined;
    if (hit && "refusal" in hit) throw new Refusal(hit.refusal, "（キャッシュ）");
    if (hit) return { value: hit.value, model: hit.model, cached: true };

    // エージェントに頼む：依頼を書き出し、答えがあれば使う（src/agentQueue.ts）。答えはファイルに残るので、キャッシュには入れない
    if (policy.type === "agent") {
      const dir = this.opt.agentQueue ?? DEFAULT_QUEUE;
      const a = agentAnswer<T>(dir, req, key);
      if (!a) throw new AgentPending(1, dir);
      this.agentAnswers++;
      this.record(req.stage, sc.model, { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
      if ("refusal" in a) throw new Refusal(a.refusal, "（エージェント）");
      return { value: a.value, model: sc.model, cached: false };
    }

    if (this.calls >= this.config.limits.maxLlmCallsPerRun)
      throw new CallLimitExceeded(`LLM の呼び出しが上限（${this.config.limits.maxLlmCallsPerRun}回）に達しました。limits.maxLlmCallsPerRun を見直してください`);
    this.calls++;

    if ((policy.type ?? "anthropic") === "openai-compatible") {
      if (this.opt.batch) throw new Error(`--batch は ${sc.provider}（openai-compatible）では使えません`);
      const r = await this.callOpenAI(sc, req, policy);
      this.usage.input += r.input;
      this.usage.output += r.output;
      this.record(req.stage, r.model, { input: r.input, output: r.output, cacheWrite: 0, cacheRead: 0 });
      if (r.refusal) { this.cache.set(req.stage, req.bucket, key, { refusal: r.refusal }); throw new Refusal(r.refusal); }
      const value = (req.schema ? parseJsonLoose(r.text) : r.text) as T;
      this.cache.set(req.stage, req.bucket, key, { value, model: r.model });
      return { value, model: r.model, cached: false };
    }

    const params: Params = {
      model: sc.model,
      max_tokens: sc.maxTokens ?? 16000,
      ...(sc.thinking === "off" ? { thinking: thinkingOff(sc.model) } : {}),
      ...(req.system ? { system: [{ type: "text" as const, text: req.system, cache_control: { type: "ephemeral" as const, ...(this.opt.batch ? { ttl: "1h" as const } : {}) } }] } : {}),
      output_config: {
        effort: sc.effort ?? "medium",
        ...(req.schema ? { format: { type: "json_schema" as const, schema: req.schema } } : {}),
      },
      messages: [{ role: "user", content: req.prompt }],
    };
    const send = () => this.anthropic().beta.messages.create({
      ...params,
      // 拒否されたときにサーバー側で別のモデルに回す（拒否の種類で行き先が決まる）。Haiku 5.5 はサーバー側のフォールバックがない。バッチでは使えない
      ...(sc.model.startsWith("claude-haiku") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
    });
    let resp: Anthropic.Beta.Messages.BetaMessage;
    if (this.opt.batch) resp = await this.enqueue(params);
    else if (req.system) {
      // 同じ前置きの呼び出しを同時に送ると、どれもキャッシュを書いてしまう（読み込みが 0 になる）。最初の1回が終わるまで、ほかは待つ
      const wk = `${sc.model}|${sha256(req.system)}`;
      const first = this.warm.get(wk);
      if (first) {
        await first.catch(() => {});
        resp = await send();
      } else {
        const p = send();
        this.warm.set(wk, p);
        try { resp = await p; } catch (e) { this.warm.delete(wk); throw e; }
      }
    } else resp = await send();

    this.usage.input += resp.usage.input_tokens;
    this.usage.output += resp.usage.output_tokens;
    this.usage.cacheWrite += resp.usage.cache_creation_input_tokens ?? 0;
    this.usage.cacheRead += resp.usage.cache_read_input_tokens ?? 0;
    this.record(req.stage, resp.model, { input: resp.usage.input_tokens, output: resp.usage.output_tokens, cacheWrite: resp.usage.cache_creation_input_tokens ?? 0, cacheRead: resp.usage.cache_read_input_tokens ?? 0 });
    if (resp.stop_reason === "refusal") {
      const cat = resp.stop_details?.category ?? null;
      this.cache.set(req.stage, req.bucket, key, { refusal: cat });
      throw new Refusal(cat);
    }
    const text = resp.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
    const value = (req.schema ? JSON.parse(text) : text) as T;
    this.cache.set(req.stage, req.bucket, key, { value, model: resp.model });
    return { value, model: resp.model, cached: false };
  }

  /** OpenAI 互換の chat/completions を呼ぶ（手元の LLM、エンタープライズの環境）。プロンプトキャッシュとバッチは無い */
  private async callOpenAI(sc: LlmStageConfig, req: LlmRequest, policy: ProviderPolicy): Promise<{ text: string; model: string; input: number; output: number; refusal: string | null }> {
    if (!policy.baseURL) throw new Error(`設定 llm.providers.${sc.provider}.baseURL がありません`);
    const key = policy.apiKeyEnv ? process.env[policy.apiKeyEnv] : undefined;
    if (policy.apiKeyEnv && !key) throw new Error(`鍵の環境変数 ${policy.apiKeyEnv} がありません（.env）`);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (key) headers[policy.apiKeyHeader === "api-key" ? "api-key" : "authorization"] = policy.apiKeyHeader === "api-key" ? key : `Bearer ${key}`;
    const mode = policy.jsonMode ?? "json_schema";
    const jsonHint = req.schema && mode !== "json_schema" ? `

次の JSON Schema に合う JSON だけを出力してください。前置きや説明は書かないでください。
${JSON.stringify(req.schema)}` : "";
    const body = {
      model: sc.model,
      [policy.maxTokensField ?? "max_tokens"]: sc.maxTokens ?? 16000,
      messages: [...(req.system ? [{ role: "system", content: req.system }] : []), { role: "user", content: req.prompt + jsonHint }],
      ...(req.schema && mode === "json_schema" ? { response_format: { type: "json_schema", json_schema: { name: "result", schema: req.schema } } } : {}),
      ...(req.schema && mode === "json_object" ? { response_format: { type: "json_object" } } : {}),
    };
    const url = `${policy.baseURL.replace(/\/$/, "")}/chat/completions${policy.query ? `?${new URLSearchParams(policy.query)}` : ""}`;
    const res = await (this.opt.fetch ?? fetch)(url, { method: "POST", headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${sc.provider} の呼び出しが失敗しました: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    const j = (await res.json()) as { model?: string; choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const ch = j.choices?.[0];
    const refusal = ch?.message?.refusal ?? (ch?.finish_reason === "content_filter" ? "content_filter" : null);
    return { text: (ch?.message?.content ?? "").trim(), model: j.model ?? sc.model, input: j.usage?.prompt_tokens ?? 0, output: j.usage?.completion_tokens ?? 0, refusal };
  }

  private record(stage: string, model: string, u: Usage) {
    const k = `${stage}|${model}`;
    const s = this.byStage.get(k) ?? { stage, model, calls: 0, longCalls: 0, costUsd: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
    s.calls++;
    s.input += u.input; s.output += u.output; s.cacheWrite += u.cacheWrite; s.cacheRead += u.cacheRead;
    const p = priceOf(model);
    if (p?.longAbove && promptTokens(u) > p.longAbove) s.longCalls++;
    // 単価の分からないモデル（手元の LLM など）は費用に足さない（unpricedCalls に数える）
    const c = callCost(model, u, { batch: this.opt.batch });
    if (Number.isNaN(c)) s.unpricedCalls = (s.unpricedCalls ?? 0) + 1;
    else s.costUsd += c;
    this.byStage.set(k, s);
  }

  /** この実行での LLM の費用の見積もり（USD）。単価の分からないモデルがあれば NaN */
  get costUsd(): number {
    return [...this.byStage.values()].reduce((a, s) => a + s.costUsd, 0);
  }

  // ---- バッチ ----
  private enqueue(params: Params): Promise<Anthropic.Beta.Messages.BetaMessage> {
    return new Promise((finish, fail) => {
      this.queue.push({ id: `r${++this.seq}`, params, finish, fail });
      if (this.timer) clearTimeout(this.timer);
      // 呼び出しが途切れたら送る（工程ごとに、まとめて1つのバッチになる）
      this.timer = setTimeout(() => void this.sendBatch(), this.opt.batchIdleMs ?? 2000);
    });
  }

  private async sendBatch() {
    const items = this.queue.splice(0, this.queue.length);
    this.timer = null;
    if (!items.length) return;
    try {
      const client = this.anthropic();
      const b = await client.beta.messages.batches.create({ requests: items.map((x) => ({ custom_id: x.id, params: x.params })) });
      log(`  バッチを送りました: ${b.id}（${items.length}件）`);
      let st = b;
      while (st.processing_status !== "ended") {
        await new Promise((r) => setTimeout(r, this.opt.batchPollMs ?? 30_000));
        st = await client.beta.messages.batches.retrieve(b.id);
        log(`  バッチ ${b.id}: 処理中 ${st.request_counts.processing}、成功 ${st.request_counts.succeeded}、失敗 ${st.request_counts.errored}`);
      }
      const byId = new Map(items.map((x) => [x.id, x]));
      for await (const r of await client.beta.messages.batches.results(b.id)) {
        const x = byId.get(r.custom_id);
        if (!x) continue;
        byId.delete(r.custom_id);
        if (r.result.type === "succeeded") x.finish(r.result.message);
        else x.fail(new Error(`バッチの呼び出しが ${r.result.type} になりました${r.result.type === "errored" ? `: ${JSON.stringify(r.result.error)}` : ""}`));
      }
      for (const x of byId.values()) x.fail(new Error("バッチの結果がありません"));
    } catch (e) {
      for (const x of items) x.fail(e);
    }
  }
}

/** 思考を切る指定。Sonnet 5.5 は disabled を受け付けず between_tools を使う。Haiku 5.5 は disabled（effort が high 以下のとき） */
export function thinkingOff(model: string): { type: "between_tools" } | { type: "disabled" } {
  if (model.startsWith("claude-sonnet-5-5")) return { type: "between_tools" };
  if (model.startsWith("claude-haiku-5-5")) return { type: "disabled" };
  throw new Error(`thinking: "off" をこのモデルで使う方法を決めていません: ${model}`);
}

/** モデルの出力から JSON を取り出す（手元の LLM は前置きやコードの囲みを付けることがある） */
export function parseJsonLoose(text: string): unknown {
  const t = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try { return JSON.parse(t); } catch { /* 次へ */ }
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error(`JSON として読めない出力です: ${t.slice(0, 120)}`);
}
