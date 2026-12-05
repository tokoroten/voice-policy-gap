// LLM の費用の見積もり（実行の記録とレポートに載せる）。請求額ではなく、トークン数と公開の単価からの概算。
// 単価は 100万トークンあたりの USD（2026-11 時点）。キャッシュの書き込みは 5分の TTL で入力の 1.25倍、1時間の TTL（バッチで使う）は 2倍。
// Haiku 5.5 は、プロンプトが 10万トークンを超える呼び出しで単価が 5倍になる。
export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** この入力トークン数を超える呼び出しは longFactor 倍 */
  longAbove?: number;
  longFactor?: number;
}

export const PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, longAbove: 100_000, longFactor: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
};

export interface CallUsage {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

/** モデルの単価を探す（日付つきの id でも前方一致で引く）。無ければ undefined */
export function priceOf(model: string): Price | undefined {
  const k = Object.keys(PRICES).find((m) => model === m || model.startsWith(`${m}-`));
  return k ? PRICES[k] : undefined;
}

/** プロンプトの大きさ（入力 + キャッシュの書き込み + 読み込み） */
export const promptTokens = (u: CallUsage) => u.input + u.cacheWrite + u.cacheRead;

/** 1回の呼び出しの費用（USD）。単価が分からないモデルは NaN */
export function callCost(model: string, u: CallUsage, opt: { batch?: boolean } = {}): number {
  const p = priceOf(model);
  if (!p) return NaN;
  const f = (p.longAbove && promptTokens(u) > p.longAbove ? p.longFactor ?? 1 : 1) * (opt.batch ? 0.5 : 1);
  const write = opt.batch ? 2 : 1.25;
  return (f * (u.input * p.input + u.output * p.output + u.cacheWrite * p.input * write + u.cacheRead * p.cacheRead)) / 1e6;
}
