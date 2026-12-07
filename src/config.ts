// 設定ファイル（vpg.config.json。API で回すなら vpg.api.config.json、試作の初めの設定は config/legacy/vpg.v0.config.json）。工程ごとのモデル、埋め込み、ペルソナ、プロンプト、費用の上限を外に出す。
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Persona } from "./types.ts";
import { readJson } from "./util.ts";

export interface LlmStageConfig {
  /** llm.providers の名前。"anthropic"（既定の種類）か、providers に書いた名前（手元の LLM、エンタープライズの環境など） */
  provider: string;
  model: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  maxTokens?: number;
  /** 思考（reasoning）。既定の "auto" はモデルの既定（Sonnet 5.5 / Haiku 5.5 は思考が動く）。"off" で切る */
  thinking?: "auto" | "off";
}

export interface ProviderPolicy {
  /** 秘匿データ（confidential）を送ってよいか。既定は false（design.md 9.1）。現場が認めた環境（エンタープライズか手元の LLM）だけ true にする */
  allowConfidential: boolean;
  /** API の種類。既定は "anthropic"。"openai-compatible" は Ollama・vLLM・LM Studio（手元）や Azure OpenAI などのエンタープライズの環境。
   *  "agent" は API を呼ばず、エージェント（この一式を開いた Claude Code・Codex など）への依頼を書き出す（src/agentQueue.ts）。声が通るのはエージェントの環境だけになる */
  type?: "anthropic" | "openai-compatible" | "agent";
  /** openai-compatible：API の入口（例：http://localhost:11434/v1）。Azure は https://<名前>.openai.azure.com/openai/deployments/<配置名> */
  baseURL?: string;
  /** openai-compatible：鍵を読む環境変数の名前（.env）。手元の LLM で鍵が要らなければ省く */
  apiKeyEnv?: string;
  /** openai-compatible：鍵を送るヘッダー。既定は "authorization"（Bearer）。Azure は "api-key" */
  apiKeyHeader?: "authorization" | "api-key";
  /** openai-compatible：URL に付ける問い合わせ（Azure の api-version など） */
  query?: Record<string, string>;
  /** openai-compatible：JSON の形を指定する方法。"json_schema"（既定）／"json_object"／"none"（指示文だけで JSON を求める） */
  jsonMode?: "json_schema" | "json_object" | "none";
  /** openai-compatible：出力の上限を送る項目の名前。既定は max_tokens。OpenAI の新しいモデル（考えるモデルなど）は max_completion_tokens */
  maxTokensField?: "max_tokens" | "max_completion_tokens";
}

export interface Config {
  /** 分野の前提。プロンプトの {expert} と {scope} に入る */
  domain: { expert: string; scope: string };
  llm: {
    reverseHyde: LlmStageConfig;
    hyde: LlmStageConfig;
    split: LlmStageConfig;
    judge: LlmStageConfig;
    /** 制度のチャンキングと、単位ごとの逆HyDE（index.chunk のときだけ使う） */
    chunk?: LlmStageConfig;
    concurrency: number;
    providers: Record<string, ProviderPolicy>;
  };
  /** pooling: e5 は "mean"（既定）、bge-m3 は "cls" */
  /** batchSize：まとめて計算する件数（既定は量子化なら 1、fp32・fp16 なら 32。量子化は組み合わせで結果が変わるため。src/embed.ts） */
  embedding: { model: string; dtype: string; e5Prefix: boolean; pooling?: "mean" | "cls"; batchSize?: number };
  reverseHyde: { plainCount: number; perPersona: number; personas: Persona[] };
  /** 声を困りごとごとに分けてから照合するか（design.md 4章 E） */
  split: { enabled: boolean; style?: "v1" | "v2" };
  /** 判定の方式。v3: 候補を要約して渡す / v4: 候補の全文を渡し、unknown の決め手と unaware の引用を出す */
  /** candidates: 候補の文章を要約（short）か全文（full）で渡すか（v5 以外）。batch: 1回の判定に渡す候補の数 */
  judge: {
    style: "v3" | "v3full" | "v4" | "v5"; candidates?: "short" | "full" | "units"; batch?: number; reasonFirst?: boolean;
    /** v5：制度の一覧を固定の前置きに載せるか。auto は一覧が catalogMaxTokens 以下なら載せ、超えたら候補の文章を毎回渡す（prompts.judgeDirect） */
    catalog?: "auto" | "always" | "never";
    /** auto のときの一覧の上限（トークンの見積もり）。既定 96000（Haiku 5.5 はプロンプトが 10万トークンを超えると単価が上がる。毎回の入力の数千トークンを残す） */
    catalogMaxTokens?: number;
    /** 候補直渡しのとき、先に短い一覧で内容だけふるい分け（prompts.judgeScreen）、"no" 以外の候補だけを詳しく判定する */
    screen?: boolean;
  };
  /** HyDE の案内文の作り方（mode）、件数、複数のときの検索のまとめ方 */
  hyde: { mode: "single" | "types" | "types+assume"; count: number; combine: "max" | "mean" };
  /** weights: 経路ごとの RRF の重み（既定はすべて 1）。実際の困りごとでは「声 ↔ 制度の本文」を下げると良かった（試作での測定） */
  search: { rrfK: number; judgeTopK: number; researchTopK: number; weights?: Partial<Record<"program" | "rhyde" | "hyde", number>> };
  limits: { maxLlmCallsPerRun: number };
  /** 索引の作り方。chunk: 制度を支援の単位に分けて文脈を足す / chunkVoices: 単位ごとの逆HyDE の声の数（0 で作らない） / fullText: 制度の本文を 700字で切らない */
  index?: { chunk?: boolean; chunkVoices?: number; fullText?: boolean };
  prompts: Record<PromptKey, { file: string; version: string; text: string }> & Partial<Record<OptionalPromptKey, { file: string; version: string; text: string }>>;
}

type PromptKey = "reverseHydePlain" | "reverseHydePersona" | "split" | "splitV2" | "hyde" | "hydeMulti" | "judge";
type OptionalPromptKey = "chunk" | "reverseHydeChunk" | "judgeDirect" | "judgeScreen";

interface RawConfig extends Omit<Config, "prompts" | "reverseHyde" | "split" | "hyde" | "judge"> {
  judge?: Config["judge"];
  split?: { enabled: boolean };
  hyde?: Partial<Config["hyde"]>;
  reverseHyde: { plainCount: number; perPersona: number; personas: string | Persona[] };
  prompts: Record<PromptKey, { file: string; version: string }> & Partial<Record<OptionalPromptKey, { file: string; version: string }>>;
}

/** 0.2 で名前を変えた設定（古い実行記録や手順のメモに残る名前を、今の名前に読み替える） */
export const RENAMED_CONFIGS: Record<string, string> = {
  "vpg.candidate.config.json": "vpg.config.json",
  "vpg.candidate-api.config.json": "vpg.api.config.json",
};

export function loadConfig(path: string): Config {
  if (!existsSync(path)) {
    // フォルダはそのままに、最後のファイルの名前だけを読み替える（道具は完全なパスにしてから渡す）
    const renamed = RENAMED_CONFIGS[basename(path)];
    const now = renamed ? join(dirname(path), renamed) : undefined;
    if (!now || !existsSync(now)) throw new Error(`設定ファイルがありません: ${path}`);
    console.error(`注意: 設定 ${path} は名前が変わりました。${now} を読みます`);
    path = now;
  }
  const base = dirname(resolve(path));
  const at = (p: string) => (isAbsolute(p) ? p : resolve(base, p));
  const raw = readJson<RawConfig>(path);
  const personas = typeof raw.reverseHyde.personas === "string" ? readJson<Persona[]>(at(raw.reverseHyde.personas)) : raw.reverseHyde.personas;
  const prompts = Object.fromEntries(
    Object.entries(raw.prompts).map(([k, v]) => [k, { ...v, text: readFileSync(at(v.file), "utf-8").replace(/\r\n/g, "\n") }]),
  ) as Config["prompts"];
  const hyde = { mode: "single" as const, count: 5, combine: "max" as const, ...raw.hyde };
  return { ...raw, judge: raw.judge ?? { style: "v3" }, split: raw.split ?? { enabled: false }, hyde, reverseHyde: { ...raw.reverseHyde, personas }, prompts };
}
