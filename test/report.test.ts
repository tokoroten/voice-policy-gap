import assert from "node:assert/strict";
import { test } from "node:test";
import { callCost } from "../src/pricing.ts";
import { renderReport } from "../src/report.ts";
import type { VoiceResult } from "../src/types.ts";

test("費用の見積もり：Haiku は 10万トークンを超えるプロンプトで 5倍、バッチは半額、知らないモデルは NaN", () => {
  const small = { input: 1_000_000, output: 0, cacheWrite: 0, cacheRead: 0 };
  assert.equal(callCost("claude-haiku-5-5", small).toFixed(4), "0.5000"); // 100万トークン > 10万 → 0.10 × 5
  const u = { input: 50_000, output: 10_000, cacheWrite: 0, cacheRead: 40_000 };
  assert.equal(callCost("claude-haiku-5-5", u).toFixed(6), ((50_000 * 0.1 + 10_000 * 0.5 + 40_000 * 0.01) / 1e6).toFixed(6));
  assert.equal(callCost("claude-haiku-5-5", u, { batch: true }).toFixed(6), ((50_000 * 0.1 + 10_000 * 0.5 + 40_000 * 0.01) / 2e6).toFixed(6));
  assert.ok(Number.isNaN(callCost("some-other-model", u)));
});

const RAW = "原文のひみつの一文です（ページに出てはいけない）";
const results: VoiceResult[] = [
  {
    id: "v1#1", voiceId: "v1", topic: "t", category: "該当", needs: "仕事の相談がしたい", unaware: false,
    unit: { text: RAW, context: RAW + "文脈", link: "", policy_relevant: true, awareness: "none", awareness_quote: RAW + "引用" },
    hyde: [{ text: RAW + "HyDE" }], searched: 20, candidates: [],
    judgments: [
      { id: "p", content_fit: "yes", eligibility: "ng", failed_requirements: ["15歳から49歳まで"], reason: "年齢で外れるという理由" },
      { id: "q", content_fit: "partial", eligibility: "unknown", failed_requirements: [], deciding: ["離職から2年以内か"], reason: "不明の理由" },
      { id: "r", content_fit: "yes", eligibility: "ok", failed_requirements: [], reason: "使える" },
    ],
  },
  { id: "v2#1", voiceId: "v2", category: "該当（要件不明）", unaware: true, needs: "どこに聞けばいいか分からない", searched: 20, candidates: [], judgments: [{ id: "q", content_fit: "yes", eligibility: "unknown", failed_requirements: [], deciding: ["離職から2年以内か"], reason: "x" }] },
];
const ix = { programs: [], byId: new Map(["p", "q", "r"].map((id) => [id, { id, name: `制度${id}`, requirements: [], sources: [{ url: `https://example.org/${id}` }] }])) } as never;

test("レポート：声の原文（分割の文・文脈・引用・HyDE）を載せず、要件の壁と決め手を集計する", () => {
  const { html, summary } = renderReport(results, ix, { voices: { name: "テスト", count: 2, sensitivity: "public", publishable: false } } as never);
  assert.ok(!html.includes("原文のひみつ"));
  assert.ok(html.includes("公開できないデータから作ったレポート"));
  assert.equal(summary.requirementWalls[0]!.programId, "p");
  assert.deepEqual(summary.undecided.map((u) => [u.programId, u.pairs, u.deciding[0]!.count]), [["q", 2, 2]]);
  assert.deepEqual(summary.awareness, { confirmed: 0, undetermined: 1 });
  assert.ok(html.includes("年齢で外れるという理由"));
});

test("レポート：集計だけ（aggregateOnly）では、判定の言い換えも載せない", () => {
  const { html } = renderReport(results, ix, undefined, { aggregateOnly: true });
  assert.ok(!html.includes("年齢で外れるという理由"));
  assert.ok(!html.includes("仕事の相談がしたい"));
  assert.ok(html.includes("15歳から49歳まで")); // 要件の原文の引用は制度の側の文なので載せる
});
