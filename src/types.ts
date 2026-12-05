// データモデル（design.md 5章）。コア全体で使う型。

/** データの区分。外部の LLM に送ってよいか（design.md 9.1） */
export type Sensitivity = "public" | "confidential";

export type RequirementField =
  | "age" | "sex" | "income" | "household" | "disability" | "region" | "employment" | "insurance" | "other";
export type RequirementOperator =
  | "eq" | "lt" | "le" | "gt" | "ge" | "in" | "not_in" | "between" | "text";

export interface Requirement {
  field: RequirementField | string;
  operator: RequirementOperator | string;
  value?: unknown;
  unit?: string;
  raw_text: string;
  ambiguous?: boolean;
}

export interface Source {
  url: string;
  title?: string;
  issuer?: string;
  fetched_at?: string;
  license?: string;
}

/** 制度・相談窓口（基準文書を制度の単位に分けたもの） */
export interface Program {
  id: string;
  name: string;
  kind?: string;
  issuer?: string;
  legal_basis?: string;
  summary?: string;
  body?: string;
  benefits?: string;
  contact?: string;
  region?: string;
  topics?: string[];
  requirements: Requirement[];
  exclusions?: string;
  sources: Source[];
  notes?: string;
  /** 取り込んだファイル名など（任意） */
  domain?: string;
  /** 支援の単位（チャンキングした索引を読んだときだけ。chunk.ts） */
  units?: ProgramChunk[];
}

/** 照合する側の声（趣旨ごとに分けたあと） */
export interface Voice {
  id: string;
  text: string;
  /** 主題・分類（任意）。集計の切り口に使う */
  topic?: string;
  attributes?: Record<string, { value: unknown; source: "explicit" | "inferred" }>;
  source?: string;
}

/** 声1件から取り出した困りごと（design.md 4章 E）。HyDE・検索・判定の単位 */
export interface VoiceUnit {
  /** `<声の id>#<番号>` */
  id: string;
  voiceId: string;
  topic?: string;
  /** 困りごと（相談者の言葉をなるべく残した一人称） */
  text: string;
  /** 困りごとに共通する事情（年齢、世帯、働き方など。書かれた事実だけ） */
  context: string;
  /** ほかの困りごととのつながり */
  link: string;
  /** 分割の時点で、公的な支援の対象になりうると見たか */
  policy_relevant: boolean;
  /** split v2：支援を知っているか（元の声からの引用で確かめたもの）。unknown_where / misbelief は ③ の根拠 */
  awareness?: "unknown_where" | "misbelief" | "none";
  awareness_quote?: string;
  /** split v2：すでに支援を求めたか。tried_failed は「アクセスの漏れ」の根拠 */
  tried?: "tried_failed" | "using" | "none";
  tried_quote?: string;
}

/** 声のデータセット全体についての情報 */
export interface VoiceSet {
  name: string;
  sensitivity: Sensitivity;
  /** 声やその加工物（要約・ベクトル・レポートの引用）を公開・再配布してよいか */
  publishable: boolean;
  license?: string;
  voices: Voice[];
}

export interface Persona {
  id: string;
  name: string;
  age?: number;
  sex?: string;
  employment?: string;
  household?: string;
  style: string;
}

/** 逆HyDE で作った想定の声 */
/** 制度の「支援の単位」（chunk.ts）。quotes は原文からの引用、requirements は Program.requirements の添字 */
export interface ProgramChunk {
  programId: string;
  index: number;
  title: string;
  context: string;
  quotes: string[];
  requirements: number[];
}

export interface SyntheticSet {
  programId: string;
  promptVersion: string;
  model: string;
  plain: string[];
  persona: Record<string, string[]>;
  refused: string[];
}

export type ContentFit = "yes" | "partial" | "listen_only" | "no";
export type Eligibility = "ok" | "ng" | "unknown";

export interface CandidateJudgment {
  id: string;
  content_fit: ContentFit;
  eligibility: Eligibility;
  failed_requirements: string[];
  /** v4：unknown のとき、何が分かれば決まるか */
  deciding?: string[];
  reason: string;
}

/** 3章の区分 */
export type Category =
  | "該当" | "③" | "該当（要件不明）" | "一部該当" | "②" | "①（話を聞く窓口のみ）" | "①"
  | "対象外（私的な悩み）" | "判定不能";

export const CATEGORIES: Category[] = [
  "該当", "③", "該当（要件不明）", "一部該当", "②", "①（話を聞く窓口のみ）", "①", "対象外（私的な悩み）", "判定不能",
];

export interface RouteHit {
  rank: number;
  score: number;
}

export interface FusedHit {
  pid: string;
  rrf: number;
  routes: Partial<Record<string, RouteHit>>;
}

/** 声1件（分割したときは困りごと1件）の照合と判定の結果 */
export interface VoiceResult {
  /** 分割したときは困りごとの id（`<声の id>#<番号>`） */
  id: string;
  /** 元の声の id */
  voiceId?: string;
  /** 分割したときの困りごと */
  unit?: Omit<VoiceUnit, "id" | "voiceId" | "topic">;
  topic?: string;
  category: Category;
  needs?: string;
  policy_relevant?: boolean;
  unaware?: boolean;
  unmet_need?: string;
  judgments: CandidateJudgment[];
  searched: number;
  candidates: FusedHit[];
  /** HyDE の案内文（複数作ったときは複数。assumed は検索のためだけの仮定） */
  hyde?: { text: string; support_type?: string; assumed?: string }[] | null;
  model?: string;
  error?: string;
}
