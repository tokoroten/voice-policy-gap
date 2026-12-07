// クラスタの照合・声ごとの照合の LLM の段を回す。呼び先は設定の llm.provider で選ぶ（guide/bulk.md 4.6.2）。
//   anthropic（既定）：Message Batches API（料金が半分）
//   openai：OpenAI の Batch API（料金が半分）。llm.batch を false にすると、普通の呼び出しを並列で回す
//   openrouter：OpenRouter（一つの鍵で各社のモデル）。既定で、データを保存しない提供者（ZDR）だけに送る。普通の呼び出しの並列
//   local：手元の LLM（Ollama、LM Studio、vLLM など）。文脈の長さ（llm.contextTokens）が要る。並列の既定は 2。費用の代わりに時間を見積もる
//   openai-compatible：Azure OpenAI、Gemini の OpenAI 互換の入口など。既定は普通の呼び出しの並列（llm.batch で Batch API）
// 入力のフォルダの <name>.input.jsonl を1つの依頼にし、答えを <name>.answer.json に書く（サブエージェントの答えと同じ形）。
// 送ったバッチの id は _batches.json に残す。回し直すと、終わっていないバッチの結果を待ち、答えの無い入力だけを新しく送る。
// 送った依頼ごとに、指示と入力の指紋を残す。入力や指示を作り直した後は、古いバッチの答えを使わない（話題の一覧を作り直したのに、前の一覧での当てはめが混ざった事故から）。
// 拒否・失敗は _failed.json に書く。費用は呼び出しごとに出して足す（長い入力の割増は呼び出しごとの規則）。Anthropic 以外の単価は道具に持たせず、設定の llm.prices に書く（無ければ「単価なし」と数える）。
// 入力の文（声）は表示しない。
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { callCost, type CallUsage } from "../../src/pricing.ts";
import { ensureDir, readJson } from "./bulk-lib.ts";
import { netPlace } from "../../src/netPlace.ts";

export type BatchJob = {
  inDir: string;
  outDir: string;
  model: string;
  /** 指示。関数なら、入力のファイルの名前ごとに違う指示（と答えの形）にできる */
  instructions: string | ((name: string) => string);
  schema: unknown | ((name: string) => unknown);
  /** 答えの JSON（スキーマの形）を、答えのファイルに書く形に直す */
  toAnswer: (parsed: { items: Record<string, unknown>[] }) => unknown;
  maxTokens?: number;
  /** 考える量（既定 low）。OpenAI 系では llm.reasoningEffort が true のときだけ reasoning_effort として送る */
  effort?: "low" | "medium" | "high";
};

/** LLM の呼び先（bulk.config.json の llm）。省けば Anthropic */
export type LlmSetting = {
  provider?: "anthropic" | "openai" | "openrouter" | "local" | "openai-compatible";
  /** OpenAI 系の入口。既定は openai なら https://api.openai.com/v1、openrouter なら https://openrouter.ai/api/v1、local なら http://localhost:11434/v1（Ollama）。Azure は https://<名前>.openai.azure.com/openai、LM Studio は http://localhost:1234/v1 */
  baseURL?: string;
  /** 手元の LLM（local）の入口が、この PC の外（組織内の別の機器）にあるとき、利用者が認めた記録（例 "2026-12-07 ○○課が確認"）。無ければ道具は送らずに止まる */
  lanApproved?: string;
  /** 鍵を読む環境変数の名前（.env）。既定は anthropic なら ANTHROPIC_API_KEY（無ければ CLAUDE_API_KEY）、openai なら OPENAI_API_KEY、openrouter なら OPENROUTER_API_KEY。手元の LLM で鍵が要らなければ省く */
  apiKeyEnv?: string;
  /** 鍵を送るヘッダー。既定は authorization（Bearer）。Azure は api-key */
  apiKeyHeader?: "authorization" | "api-key";
  /** URL に付ける問い合わせ（Azure の api-version など） */
  query?: Record<string, string>;
  /** Batch API を使うか。既定は openai なら true、ほかは false（openrouter・local には Batch API が無い） */
  batch?: boolean;
  /** Batch API の依頼の行に書く endpoint（既定 /v1/chat/completions。Azure は /chat/completions） */
  batchEndpoint?: string;
  /** 普通の呼び出しの並列の数（既定 8。local は 2。手元の機械では、増やすと遅くなるか落ちる） */
  concurrency?: number;
  /** JSON の形の指定。json_schema（既定）／json_object／none（指示文だけで JSON を求める）。古いモデルや手元の LLM で json_schema が通らないときに変える */
  jsonMode?: "json_schema" | "json_object" | "none";
  /** 出力の上限を送る項目の名前。openai の既定は max_completion_tokens、ほかは max_tokens */
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  /** 考える量（reasoning_effort）を送るか（考えるモデルだけ。既定 false） */
  reasoningEffort?: boolean;
  /** Batch API の割引（既定 openai は 0.5、ほかは 1。単価に掛ける） */
  batchDiscount?: number;
  /** モデルごとの単価（100万トークンあたりの USD）。cacheRead はキャッシュに当たった入力。Anthropic のモデルは道具が持つ単価を使う */
  prices?: Record<string, { input: number; output: number; cacheRead?: number }>;
  /** モデルの文脈の長さ（トークン）。local では必ず書く（Ollama は num_ctx、OLLAMA_CONTEXT_LENGTH）。書けば、指示と入力が収まらない依頼は送らずに失敗に記す */
  contextTokens?: number;
  /** 文脈の長さのうち、答えのために空けておく量（既定 4000） */
  outputReserve?: number;
  /** OpenRouter の送り先の絞り込み（provider の項目として送る） */
  openrouter?: {
    /** データを保存しない（Zero Data Retention）提供者だけに送る。既定 true。false にするのは、機密でない声（公開データ・架空の例）だけ */
    zdr?: boolean;
    /** 入力を学習に使う提供者を除く（data_collection: deny）。既定 true */
    denyDataCollection?: boolean;
    /** 使う提供者を絞る・順に試す（例 ["anthropic", "openai"]） */
    only?: string[];
    order?: string[];
    /** 絞った先が使えないとき、ほかの提供者に回すか（既定 true。order だけでは止めない） */
    allowFallbacks?: boolean;
  };
};

type Runtime = { fetch: typeof fetch; pollMs: number };
let LLM: LlmSetting = {};
let localChecked = "";
let RT: Runtime = { fetch: (...a) => fetch(...a), pollMs: 60_000 };
/** 設定の llm を使うようにする（bulk.ts・bulk-funnel.ts が設定を読んだあとに呼ぶ）。rt は試験のため */
export function useLlm(s: LlmSetting | undefined, rt: Partial<Runtime> = {}) {
  LLM = s ?? {};
  localChecked = "";
  RT = { ...RT, ...rt };
}
export const providerOf = () => LLM.provider ?? "anthropic";
const isOpenAI = () => providerOf() !== "anthropic";
const DEFAULT_BASE: Record<string, string> = { openai: "https://api.openai.com/v1", openrouter: "https://openrouter.ai/api/v1", local: "http://localhost:11434/v1" };
const DEFAULT_KEY: Record<string, string> = { openai: "OPENAI_API_KEY", openrouter: "OPENROUTER_API_KEY" };
/** 依頼の長さの見積もり（トークン）。多めに見る：ASCII 以外（日本語）は1文字1トークン、ASCII は3文字1トークン */
export function estTokens(text: string): number {
  let ascii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 128) ascii++;
  return Math.ceil(text.length - ascii + ascii / 3);
}
/** 指示と入力が文脈に収まるか。収まらなければ理由、収まるなら送ってよい出力の上限を返す */
function fitContext(system: string, user: string, maxTokens: number): { error: string } | { maxTokens: number; est: number } {
  const est = estTokens(system) + estTokens(user) + 50;
  const ctx = LLM.contextTokens;
  if (!ctx) return { maxTokens, est };
  const reserve = LLM.outputReserve ?? 4000;
  if (est + reserve > ctx) return { error: `文脈の長さを超える（見積もり ${est} + 答えの分 ${reserve} > ${ctx}）` };
  return { maxTokens: Math.min(maxTokens, ctx - est), est };
}
/** 手元の LLM は、文脈の長さを超えた入力を黙って切ることがある。受け取った入力のトークン数が、見積もりよりずっと少ないか、文脈いっぱいなら疑う */
function truncatedSuspect(est: number, promptTokens: number): boolean {
  if (providerOf() !== "local" || !promptTokens) return false;
  return promptTokens < est * 0.4 || (!!LLM.contextTokens && promptTokens >= LLM.contextTokens * 0.97);
}
/** 手元の LLM の入口が動いていて、モデルがあるか（モデルの一覧の窓口で確かめる） */
async function checkLocal(model: string) {
  if (providerOf() !== "local" || localChecked === model) return;
  if (!LLM.contextTokens) throw new Error("手元の LLM（local）では、設定 llm.contextTokens（モデルの文脈の長さ）が要ります。Ollama なら、ollama show <モデル> と、サーバーの OLLAMA_CONTEXT_LENGTH（既定は短い）を確かめて、小さいほうを書く");
  let ids: string[];
  try { ids = (((await oaiFetch("GET", "/models", undefined, false, 1)) as { data?: { id: string }[] }).data ?? []).map((m) => m.id); }
  catch (e) { throw new Error(`手元の LLM の入口（${LLM.baseURL ?? DEFAULT_BASE.local}）に繋がりません。Ollama なら ollama serve で動かす（${String((e as Error).message).slice(0, 120)}）`); }
  if (ids.length && !ids.includes(model) && !ids.includes(model + ":latest")) throw new Error(`手元の LLM に ${model} がありません（あるもの：${ids.slice(0, 10).join(", ")}）。Ollama なら ollama pull ${model}`);
  localChecked = model;
}
/** OpenRouter の送り先の絞り込み。既定で、データを保存しない・学習に使わない提供者だけにし、構造化出力に対応する提供者だけに回す */
function routing() {
  if (providerOf() !== "openrouter") return {};
  const o = LLM.openrouter ?? {};
  return {
    provider: {
      require_parameters: true,
      ...(o.zdr ?? true ? { zdr: true } : {}),
      ...(o.denyDataCollection ?? true ? { data_collection: "deny" } : {}),
      ...(o.only ? { only: o.only } : {}),
      ...(o.order ? { order: o.order } : {}),
      ...(o.allowFallbacks === false ? { allow_fallbacks: false } : {}),
    },
    usage: { include: true },
  };
}
const fmtDur = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)}秒` : ms < 5_400_000 ? `${Math.round(ms / 60_000)}分` : `${(ms / 3_600_000).toFixed(1)}時間`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 考えを切る指定。モデルで書き方が違う（2026-12 時点）：Haiku は disabled、Sonnet 5 系は between_tools、
 * Opus 5 系は切れないので adaptive にし、考える量（effort）を low にする */
type Thinking = { type: "disabled" } | { type: "adaptive" };
const noThinking = (model: string): Thinking =>
  /^claude-sonnet-5/.test(model) ? ({ type: "between_tools" } as unknown as Thinking) : /^claude-opus-5/.test(model) ? { type: "adaptive" } : { type: "disabled" };

function loadEnv() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  if (!process.env.ANTHROPIC_API_KEY && process.env.CLAUDE_API_KEY) process.env.ANTHROPIC_API_KEY = process.env.CLAUDE_API_KEY;
}

/** 呼び先とモデルの組み合わせを確かめる。Claude の既定のモデル名のまま、ほかの呼び先に送らない */
function checkModel(model: string) {
  if (isOpenAI() && /^claude-/.test(model))
    throw new Error(`呼び先が ${providerOf()} なのに、モデルが ${model}（Claude の既定）です。設定（extract.model、rhyde.model、funnel.cheapModel・strongModel・singlesModel）に、使うモデルの名前を書いてください`);
}

/** 1回の呼び出しの費用（USD）。単価が分からなければ NaN */
function costOf(model: string, u: CallUsage, batch: boolean, reported?: number): number {
  if (!isOpenAI()) return callCost(model, u, { batch });
  const p = LLM.prices?.[model];
  // OpenRouter は呼び出しごとの費用を返す。手元の LLM は単価を書かなければ 0
  if (!p && reported !== undefined) return reported;
  if (!p) return providerOf() === "local" ? 0 : NaN;
  const f = batch ? LLM.batchDiscount ?? (providerOf() === "openai" ? 0.5 : 1) : 1;
  return (f * (u.input * p.input + u.cacheRead * (p.cacheRead ?? p.input) + u.output * p.output)) / 1e6;
}

// ---------- OpenAI 系 ----------
function oaiAccess() {
  const p = providerOf();
  const base = (LLM.baseURL ?? DEFAULT_BASE[p] ?? "").replace(/\/$/, "");
  if (!base) throw new Error("設定 llm.baseURL がありません（openai-compatible では入口の URL が要る）");
  // 手元の LLM は、この PC の中だけ。組織内の別の機器なら、利用者が認めた記録（llm.lanApproved）が要る。外のサービスなら provider を替える
  if (p === "local") {
    const place = netPlace(base);
    if (place === "outside" || place === "unknown") throw new Error(`手元の LLM（local）の入口（${base}）が、この PC の外のサービスに見えます。外のサービスなら provider を openai-compatible にし、送ってよいかを利用者に確かめる`);
    if (place === "lan" && !LLM.lanApproved) throw new Error(`手元の LLM（local）の入口（${base}）は、この PC ではなく組織内の別の機器です。声がその機器に送られるので、利用者に確かめ、認めたら設定 llm.lanApproved に日付と確認者を書く`);
  }
  const envName = LLM.apiKeyEnv ?? DEFAULT_KEY[p];
  const key = envName ? process.env[envName] : undefined;
  if (envName && !key) throw new Error(`鍵の環境変数 ${envName} がありません（.env に書く。値は表示しない）`);
  const headers: Record<string, string> = {};
  if (key) { if (LLM.apiKeyHeader === "api-key") headers["api-key"] = key; else headers.authorization = `Bearer ${key}`; }
  const url = (path: string) => `${base}${path}${LLM.query ? `${path.includes("?") ? "&" : "?"}${new URLSearchParams(LLM.query)}` : ""}`;
  return { headers, url };
}

async function oaiFetch(method: string, path: string, body?: unknown, raw = false, tries = 5): Promise<unknown> {
  const { headers, url } = oaiAccess();
  const isForm = body instanceof FormData;
  for (let attempt = 1; ; attempt++) {
    const res = await RT.fetch(url(path), { method, headers: { ...headers, ...(body && !isForm ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) });
    if (res.ok) return raw ? res.text() : res.json();
    // 混み合い・一時的な失敗は、間を空けて5回まで
    if ((res.status === 429 || res.status >= 500) && attempt < tries) { await sleep(Math.min(RT.pollMs, 2000 * 2 ** attempt)); continue; }
    throw new Error(`${providerOf()} の呼び出しが失敗しました（${method} ${path.split("?")[0]}）: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
}

/** OpenAI の構造化出力の strict は、すべての object が additionalProperties: false で、properties を全部 required に持つときだけ使える */
function strictable(s: unknown): boolean {
  if (!s || typeof s !== "object") return true;
  const o = s as Record<string, unknown>;
  if (o.type === "object") {
    const props = Object.keys((o.properties as Record<string, unknown>) ?? {});
    const req = new Set((o.required as string[]) ?? []);
    if (o.additionalProperties !== false || props.some((p) => !req.has(p))) return false;
  }
  return Object.values(o).every((v) => (Array.isArray(v) ? v.every(strictable) : strictable(v)));
}

function chatBody(model: string, system: string, user: string, schema: unknown, maxTokens: number, effort?: string) {
  const mode = LLM.jsonMode ?? "json_schema";
  const hint = schema && mode !== "json_schema" ? `\n\n次の JSON Schema に合う JSON だけを出力してください。前置きや説明は書かないでください。\n${JSON.stringify(schema)}` : "";
  const field = LLM.maxTokensField ?? (providerOf() === "openai" ? "max_completion_tokens" : "max_tokens");
  return {
    model, [field]: maxTokens,
    messages: [{ role: "system", content: system }, { role: "user", content: user + hint }],
    ...(schema && mode === "json_schema" ? { response_format: { type: "json_schema", json_schema: { name: "result", strict: strictable(schema), schema } } } : {}),
    ...(schema && mode === "json_object" ? { response_format: { type: "json_object" } } : {}),
    ...(LLM.reasoningEffort && effort ? { reasoning_effort: effort } : {}),
    ...routing(),
  };
}

type Reply = { text: string; usage: CallUsage; stop: "ok" | "refusal" | "max_tokens"; reported?: number };
type ChatJson = { choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; cost?: number } };
function readChat(j: ChatJson): Reply {
  const ch = j.choices?.[0];
  const cached = j.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const usage = { input: (j.usage?.prompt_tokens ?? 0) - cached, output: j.usage?.completion_tokens ?? 0, cacheWrite: 0, cacheRead: cached };
  const stop = ch?.message?.refusal || ch?.finish_reason === "content_filter" ? "refusal" : ch?.finish_reason === "length" ? "max_tokens" : "ok";
  return { text: (ch?.message?.content ?? "").trim(), usage, stop, ...(typeof j.usage?.cost === "number" ? { reported: j.usage.cost } : {}) };
}

/** JSON の前後に飾りが付いたときも読む（json_object・none のとき） */
function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { /* 次へ */ }
  const m = text.match(/\{[\s\S]*\}/);
  if (m) return JSON.parse(m[0]);
  throw new Error("JSON が読めない");
}

/** 1回の呼び出し（一括処理ではない）。答えの形を JSON のスキーマで固定し、読んだ JSON と費用を返す。話題づくりなど、件数の少ない段で使う */
export async function callJson<T>(o: { model: string; system: string; user: string; schema: unknown; thinking?: boolean; maxTokens?: number }) {
  loadEnv();
  checkModel(o.model);
  for (let attempt = 1; ; attempt++) {
    let text: string, stop: string, u: CallUsage, reported: number | undefined;
    if (isOpenAI()) {
      await checkLocal(o.model);
      const fit = fitContext(o.system, o.user, o.maxTokens ?? 32000);
      if ("error" in fit) throw new Error(fit.error);
      const r = readChat((await oaiFetch("POST", "/chat/completions", chatBody(o.model, o.system, o.user, o.schema, fit.maxTokens, o.thinking ? "high" : "low"))) as ChatJson);
      if (truncatedSuspect(fit.est, r.usage.input + r.usage.cacheRead)) throw new Error(`入力が文脈の長さで切られた疑い（受け取った入力 ${r.usage.input + r.usage.cacheRead} トークン、見積もり ${fit.est}）。手元の LLM の文脈の長さを確かめる`);
      ({ text, stop, reported } = r); u = r.usage;
    } else {
      const client = new Anthropic();
      const m = await client.messages.stream({
        model: o.model, max_tokens: o.maxTokens ?? 32000,
        thinking: o.thinking ? { type: "adaptive" } : noThinking(o.model),
        output_config: { ...(!o.thinking && /^claude-opus-5/.test(o.model) ? { effort: "low" } : {}), format: { type: "json_schema", schema: o.schema as Record<string, unknown> } },
        system: o.system, messages: [{ role: "user", content: o.user }],
      } as Parameters<typeof client.messages.stream>[0]).finalMessage();
      u = { input: m.usage.input_tokens, output: m.usage.output_tokens, cacheWrite: m.usage.cache_creation_input_tokens ?? 0, cacheRead: m.usage.cache_read_input_tokens ?? 0 };
      text = m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      stop = m.stop_reason === "end_turn" ? "ok" : String(m.stop_reason);
    }
    const cost = costOf(o.model, u, false, reported) || 0;
    if (stop === "ok") { try { return { data: parseJson(text) as T, cost, usage: u }; } catch { /* 次へ */ } }
    if (attempt >= 3) throw new Error(`答えが読めません（${stop}）`);
  }
}

export async function runBatch(job: BatchJob) {
  loadEnv();
  checkModel(job.model);
  ensureDir(job.outDir);
  const prov = providerOf();
  const stateFile = join(job.outDir, "_batches.json"), failFile = join(job.outDir, "_failed.json");
  const state: { ids: string[]; usage: Record<string, number>; costUSD: number; unpriced?: number; provider?: string; sent?: Record<string, Record<string, string>> } = existsSync(stateFile)
    ? readJson(stateFile) : { ids: [], usage: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, costUSD: 0 };
  // 呼び先を替えたのに、前の呼び先のバッチが残っていると取りに行けない
  if (state.ids.length && (state.provider ?? "anthropic") !== prov)
    throw new Error(`${job.outDir} には、${state.provider ?? "anthropic"} に送ったバッチが残っています。呼び先（${prov}）を替えるときは、このフォルダを別の名前に移してから回す`);
  state.provider = prov;
  const sys = (n: string) => (typeof job.instructions === "function" ? job.instructions(n) : job.instructions);
  const user = (n: string) => "入力（1行1件）：\n" + readFileSync(join(job.inDir, `${n}.input.jsonl`), "utf8");
  const schemaOf = (n: string) => (typeof job.schema === "function" ? job.schema(n) : job.schema);
  const print = (n: string) => existsSync(join(job.inDir, `${n}.input.jsonl`)) ? createHash("sha256").update(job.model + "\n" + sys(n) + "\n" + user(n)).digest("hex").slice(0, 16) : "";
  let stale = 0;
  const failed: Record<string, string> = existsSync(failFile) ? readJson(failFile) : {};
  const save = () => { writeFileSync(stateFile, JSON.stringify(state, null, 1)); writeFileSync(failFile, JSON.stringify(failed, null, 1)); };
  const has = (name: string) => existsSync(join(job.outDir, `${name}.answer.json`));
  /** バッチの答えが、今の入力・指示に対するものか（指紋）。違えば使わない */
  const fresh = (id: string, name: string) => {
    const fp = state.sent?.[id]?.[name];
    if (fp === undefined) { console.error(`注意：${id} の ${name} は指紋の記録が無い（古い形）。入力を作り直した後なら、この答えは使えない`); return true; }
    if (fp !== print(name)) { stale++; return false; }
    return true;
  };
  /** 答えを1つ受け取る：費用を足し、答えのファイルを書くか、失敗に記す */
  const accept = (name: string, r: Reply, batch: boolean) => {
    for (const k of Object.keys(r.usage) as (keyof CallUsage)[]) state.usage[k] = (state.usage[k] ?? 0) + r.usage[k];
    const c = costOf(job.model, r.usage, batch, r.reported);
    if (Number.isNaN(c)) state.unpriced = (state.unpriced ?? 0) + 1; else state.costUSD += c;
    if (r.stop !== "ok") { failed[name] = r.stop; return; }
    try {
      writeFileSync(join(job.outDir, `${name}.answer.json`), JSON.stringify(job.toAnswer(parseJson(r.text) as { items: Record<string, unknown>[] })));
      delete failed[name];
    } catch { failed[name] = "JSON が読めない"; }
  };
  const todoNow = () => readdirSync(job.inDir).filter((f) => f.endsWith(".input.jsonl")).map((f) => f.replace(".input.jsonl", "")).filter((n) => !has(n)).sort();

  if (prov === "anthropic") await anthropicRun();
  else if (LLM.batch ?? prov === "openai") {
    if (prov === "openrouter" || prov === "local") throw new Error(`${prov} には Batch API がありません。設定 llm.batch を外す`);
    await openaiBatchRun();
  }
  else await syncRun();
  if (stale) console.error(`古いバッチの答え ${stale}件は、今の入力・指示と違うため使わない`);
  save();
  const answers = readdirSync(job.outDir).filter((f) => f.endsWith(".answer.json")).length;
  return { provider: prov, model: job.model, answers, failed: Object.keys(failed).length, usage: state.usage, costUSD: +state.costUSD.toFixed(3), unpricedCalls: state.unpriced ?? 0 };

  // ---- Anthropic：Message Batches ----
  async function anthropicRun() {
    const client = new Anthropic();
    async function collect(id: string) {
      let st = await client.beta.messages.batches.retrieve(id);
      while (st.processing_status !== "ended") {
        console.error(`${new Date().toLocaleTimeString()} ${id}: 処理中 ${st.request_counts.processing}、成功 ${st.request_counts.succeeded}、失敗 ${st.request_counts.errored}`);
        await sleep(RT.pollMs);
        st = await client.beta.messages.batches.retrieve(id);
      }
      for await (const r of await client.beta.messages.batches.results(id)) {
        const name = r.custom_id;
        if (has(name) || !fresh(id, name)) continue;
        if (r.result.type !== "succeeded") { failed[name] = r.result.type; continue; }
        const m = r.result.message;
        const usage = { input: m.usage.input_tokens, output: m.usage.output_tokens, cacheWrite: m.usage.cache_creation_input_tokens ?? 0, cacheRead: m.usage.cache_read_input_tokens ?? 0 };
        const stop = m.stop_reason === "refusal" ? "refusal" : m.stop_reason === "max_tokens" ? "max_tokens" : "ok";
        accept(name, { text: m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""), usage, stop }, true);
      }
      save();
    }
    for (const id of state.ids) await collect(id);
    const todo = todoNow();
    for (let i = 0; i < todo.length; i += 5000) {
      const chunk = todo.slice(i, i + 5000);
      const b = await client.beta.messages.batches.create({
        requests: chunk.map((n) => ({
          custom_id: n,
          params: {
            model: job.model, max_tokens: job.maxTokens ?? 24000, thinking: noThinking(job.model),
            output_config: { effort: job.effort ?? ("low" as const), format: { type: "json_schema" as const, schema: schemaOf(n) as Record<string, unknown> } },
            system: [{ type: "text" as const, text: sys(n), cache_control: { type: "ephemeral" as const, ttl: "1h" as const } }],
            messages: [{ role: "user" as const, content: user(n) }],
          },
        })),
      });
      console.error(`送りました ${b.id}（${chunk.length}件）`);
      state.ids.push(b.id);
      (state.sent ??= {})[b.id] = Object.fromEntries(chunk.map((n) => [n, print(n)]));
      save();
      await collect(b.id);
    }
  }

  // ---- OpenAI 系：Batch API（入力を JSONL のファイルで送り、終わったら答えのファイルを取る） ----
  async function openaiBatchRun() {
    const done = new Set(["completed", "failed", "expired", "cancelled"]);
    async function collect(id: string) {
      type B = { status: string; output_file_id?: string | null; error_file_id?: string | null; request_counts?: { total?: number; completed?: number; failed?: number }; errors?: unknown };
      let b = (await oaiFetch("GET", `/batches/${id}`)) as B;
      while (!done.has(b.status)) {
        console.error(`${new Date().toLocaleTimeString()} ${id}: ${b.status}、済み ${b.request_counts?.completed ?? 0}/${b.request_counts?.total ?? "?"}、失敗 ${b.request_counts?.failed ?? 0}`);
        await sleep(RT.pollMs);
        b = (await oaiFetch("GET", `/batches/${id}`)) as B;
      }
      if (b.status !== "completed") console.error(`${id}: ${b.status}（答えの無い入力は、次に回したときに送り直す）${b.errors ? " " + JSON.stringify(b.errors).slice(0, 300) : ""}`);
      for (const fid of [b.output_file_id, b.error_file_id]) {
        if (!fid) continue;
        const text = (await oaiFetch("GET", `/files/${fid}/content`, undefined, true)) as string;
        for (const line of text.split("\n").filter((l) => l.trim())) {
          const r = JSON.parse(line) as { custom_id: string; response?: { status_code?: number; body?: ChatJson } | null; error?: { code?: string; message?: string } | null };
          const name = r.custom_id;
          if (has(name) || !fresh(id, name)) continue;
          if (r.error || !r.response || r.response.status_code !== 200) { failed[name] = r.error?.code ?? `HTTP ${r.response?.status_code ?? "?"}`; continue; }
          accept(name, readChat(r.response.body ?? {}), true);
        }
      }
      save();
    }
    for (const id of state.ids) await collect(id);
    const todo = todoNow();
    const endpoint = LLM.batchEndpoint ?? "/v1/chat/completions";
    // 1つのバッチは 5万件・200MB まで。余裕をみて 5000件・150MB で区切る
    let i = 0;
    while (i < todo.length) {
      const lines: string[] = [], names: string[] = [];
      let bytes = 0;
      while (i < todo.length && names.length < 5000) {
        const n = todo[i]!;
        const line = JSON.stringify({ custom_id: n, method: "POST", url: endpoint, body: chatBody(job.model, sys(n), user(n), schemaOf(n), job.maxTokens ?? 24000, job.effort ?? "low") });
        const len = Buffer.byteLength(line) + 1;
        if (names.length && bytes + len > 150e6) break;
        lines.push(line); names.push(n); bytes += len; i++;
      }
      const fd = new FormData();
      fd.append("purpose", "batch");
      fd.append("file", new Blob([lines.join("\n") + "\n"], { type: "application/jsonl" }), "input.jsonl");
      const file = (await oaiFetch("POST", "/files", fd)) as { id: string };
      const b = (await oaiFetch("POST", "/batches", { input_file_id: file.id, endpoint, completion_window: "24h" })) as { id: string };
      console.error(`送りました ${b.id}（${names.length}件、${(bytes / 1e6).toFixed(1)}MB）`);
      state.ids.push(b.id);
      (state.sent ??= {})[b.id] = Object.fromEntries(names.map((n) => [n, print(n)]));
      save();
      await collect(b.id);
    }
  }

  // ---- 普通の呼び出しを並列で（Batch API が無い呼び先） ----
  async function syncRun() {
    const todo = todoNow();
    if (!todo.length) return;
    await checkLocal(job.model);
    const width = Math.max(1, LLM.concurrency ?? (prov === "local" ? 2 : 8));
    const t0 = Date.now();
    let next = 0, n = 0, ok = 0, cut = 0, lastLog = t0;
    let abort = "";
    const worker = async () => {
      while (next < todo.length && !abort) {
        const name = todo[next++]!;
        try {
          const fit = fitContext(sys(name), user(name), job.maxTokens ?? 24000);
          if ("error" in fit) failed[name] = fit.error;
          else {
            const r = readChat((await oaiFetch("POST", "/chat/completions", chatBody(job.model, sys(name), user(name), schemaOf(name), fit.maxTokens, job.effort ?? "low"))) as ChatJson);
            if (truncatedSuspect(fit.est, r.usage.input + r.usage.cacheRead)) {
              failed[name] = `入力が文脈の長さで切られた疑い（受け取った入力 ${r.usage.input + r.usage.cacheRead}、見積もり ${fit.est} トークン）`;
              // 初めから続けて切られるなら、サーバーの文脈の長さが設定より短い。何時間も回して全部捨てる前に止める
              if (++cut >= 3 && ok === 0) abort = "続けて3件、入力が切られた疑い。サーバーの文脈の長さ（Ollama は OLLAMA_CONTEXT_LENGTH）と、設定 llm.contextTokens を確かめる";
            } else { accept(name, r, false); if (has(name)) ok++; }
          }
        } catch (e) { failed[name] = String((e as Error).message).slice(0, 200); }
        n++;
        // 進み具合と、残りの時間の見積もり（並列の分も含めた実際の速さから）
        if (n % 20 === 0 || Date.now() - lastLog > 60_000 || n === todo.length) {
          lastLog = Date.now();
          save();
          const left = ((Date.now() - t0) / n) * (todo.length - n);
          console.error(`${new Date().toLocaleTimeString()} ${n}/${todo.length}${n < todo.length ? `、残り約 ${fmtDur(left)}` : ""}`);
        }
      }
    };
    console.error(`${prov}：${todo.length}件を、並列 ${width} で送ります`);
    await Promise.all(Array.from({ length: width }, worker));
    if (abort) { save(); throw new Error(abort); }
  }
}
