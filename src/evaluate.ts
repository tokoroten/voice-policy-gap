// 評価（design.md 10章）: holdout の架空の声（正解の制度が分かっている）で、検索の再現率を測る。
import type { Config } from "./config.ts";
import { Embedder } from "./embed.ts";
import { embedHyde, hydeAll } from "./hyde.ts";
import { Llm } from "./llm.ts";
import { assertSameModel, holdout, type ProgramIndex } from "./programIndex.ts";
import { FUSIONS, ROUTES, goldRank, metrics, quantile, rrf, type RouteName } from "./search.ts";

export interface EvalResult {
  embeddingModel: string;
  n: number;
  programs: number;
  summary: Record<string, ReturnType<typeof metrics>>;
  byPersona: Record<string, ReturnType<typeof metrics>>;
  goldScore: Record<RouteName, { p05: number | null; p10: number | null; p50: number | null }>;
  hydeRefused: number;
  hyde: { mode: string; count: number; combine: string };
  /** 年齢・世帯・働き方などの要件がある制度が正解のものだけ（3通りの統合） */
  withRequirements: ReturnType<typeof metrics> & { programs: number };
  /** holdout ごとの正解の順位（3通りの統合）。設定どうしを対で比べるのに使う */
  ranks: Record<string, number>;
}

export async function evaluate(ix: ProgramIndex, config: Config, llm: Llm, embedder: Embedder): Promise<EvalResult> {
  assertSameModel(ix, config);
  const items = holdout(ix.programs, ix.synthetic);
  // holdout は制度から作った架空の声なので公開データとして扱う
  const hyde = await hydeAll(items, "public", "shared", config, llm, "HyDE（holdout）");
  const qv = await embedder.embed(items.map((x) => x.text), "voice", "holdout");
  const hById = await embedHyde(hyde, (t) => embedder.embed(t, "hyde", "holdout の HyDE"));
  // 年齢・世帯・働き方などの要件がある制度（仮定した事情が効くはずの制度）
  const REQ = new Set(["age", "sex", "household", "employment", "income", "insurance"]);
  const reqProg = new Set(ix.programs.filter((p) => p.requirements.some((r) => REQ.has(r.field))).map((p) => p.id));
  const reqRanks: number[] = [];
  const perItem: Record<string, number> = {};

  const ranks: Record<string, number[]> = Object.fromEntries(Object.keys(FUSIONS).map((f) => [f, []]));
  const persona: Record<string, number[]> = {};
  const gold: Record<RouteName, number[]> = { program: [], rhyde: [], hyde: [] };
  items.forEach((it, i) => {
    const routes = ix.index.searchRoutes({ voice: qv[i]!, hyde: hById.get(it.id) ?? null }, config.hyde.combine);
    for (const [f, rs] of Object.entries(FUSIONS)) {
      if (rs.some((r) => !routes[r])) continue;
      const ranking = rs.length === 1 ? routes[rs[0]!]! : rrf(routes, rs, config.search.rrfK, config.search.weights);
      ranks[f]!.push(goldRank(ranking, it.gold));
    }
    const all = rrf(routes, Object.keys(routes) as RouteName[], config.search.rrfK, config.search.weights);
    (persona[it.persona] ??= []).push(goldRank(all, it.gold));
    if (reqProg.has(it.gold)) reqRanks.push(goldRank(all, it.gold));
    perItem[it.id] = goldRank(all, it.gold);
    for (const r of Object.keys(ROUTES) as RouteName[]) {
      const g = routes[r]?.find((x) => x.pid === it.gold);
      if (g) gold[r].push(g.score);
    }
  });
  return {
    embeddingModel: ix.meta.embeddingModel,
    n: items.length,
    programs: ix.programs.length,
    summary: Object.fromEntries(Object.entries(ranks).filter(([, r]) => r.length).map(([f, r]) => [f, metrics(r)])),
    byPersona: Object.fromEntries(Object.entries(persona).map(([p, r]) => [p, metrics(r)])),
    goldScore: Object.fromEntries((Object.keys(gold) as RouteName[]).map((r) => [r, { p05: quantile(gold[r], 0.05), p10: quantile(gold[r], 0.1), p50: quantile(gold[r], 0.5) }])) as EvalResult["goldScore"],
    hydeRefused: [...hyde.values()].filter((v) => v === null).length,
    hyde: { mode: config.hyde.mode, count: config.hyde.mode === "single" ? 1 : config.hyde.count, combine: config.hyde.combine },
    withRequirements: { ...metrics(reqRanks), programs: reqProg.size },
    ranks: perItem,
  };
}

export function printEval(e: EvalResult): string {
  const pct = (x: number) => (x * 100).toFixed(1).padStart(5);
  const lines = [`埋め込み=${e.embeddingModel}  HyDE=${e.hyde.mode}×${e.hyde.count}（${e.hyde.combine}）  holdout=${e.n}  制度=${e.programs}  HyDE拒否=${e.hydeRefused}`, "統合".padEnd(16) + "R@1    R@3    R@5    R@10   MRR"];
  for (const [f, m] of Object.entries(e.summary)) lines.push(f.padEnd(16) + [m.r1, m.r3, m.r5, m.r10].map(pct).join("  ") + "  " + m.mrr.toFixed(3));
  const w = e.withRequirements;
  lines.push(`要件のある制度 ${w.programs}件が正解のもの（${w.n}件）: R@1 ${pct(w.r1)}  R@10 ${pct(w.r10)}  MRR ${w.mrr.toFixed(3)}`);
  lines.push("\nペルソナ別（3通りの統合）");
  for (const [p, m] of Object.entries(e.byPersona)) lines.push(`  ${p.padEnd(12)} R@1 ${pct(m.r1)}  R@10 ${pct(m.r10)}`);
  return lines.join("\n");
}
