import assert from "node:assert/strict";
import { test } from "node:test";
import { callCost } from "../src/pricing.ts";
import { renderReport } from "../src/report.ts";
import { findWindowLeaks } from "../src/reportGuard.ts";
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
  assert.ok(!html.includes("15歳から49歳まで")); // 件数が 3 未満の制度の行は伏せる
  assert.ok(html.includes("本人が特定されないよう伏せています"));
  const low = renderReport(results, ix, undefined, { aggregateOnly: true, minCount: 1 }).html;
  assert.ok(low.includes("15歳から49歳まで")); // 要件の原文の引用は制度の側の文なので、伏せなければ載る
  assert.ok(!low.includes("年齢で外れるという理由"));
});

test("レポート：伏せる基準は元の声の数。1つの声が3つの困りごとに分かれても1と数え、出典にも名前を出さない。帯は集計だけの版の文にする", () => {
  const one = (k: number): VoiceResult => ({ id: `w1#${k}`, voiceId: "w1", category: "該当（要件不明）", unaware: false, searched: 20, candidates: [],
    judgments: [{ id: "q", content_fit: "yes", eligibility: "unknown", failed_requirements: [], deciding: ["ひとりの事情"], reason: "x" }] });
  const rs = [one(1), one(2), one(3)];
  const { html, summary } = renderReport(rs, ix, { voices: { name: "相談記録_山田", count: 1, sensitivity: "confidential", publishable: false } } as never, { aggregateOnly: true, title: "run-20261207-01" });
  assert.equal(summary.undecided[0]!.pairs, 3);
  assert.equal(summary.undecided[0]!.voices, 1);
  assert.equal(summary.undecided[0]!.deciding[0]!.voices, 1);
  assert.ok(!html.includes("ひとりの事情"));
  assert.ok(!html.includes("制度q")); // 出典の表にも出さない
  assert.ok(!html.includes("相談記録_山田")); // 声のファイルの名前を題名にも実行の記録にも出さない
  assert.ok(html.includes("run-20261207-01"));
  assert.ok(html.includes("3 未満")); // 区分の小さな数
  assert.ok(!html.includes("公開できないデータから作ったレポート")); // 集計だけの版には「配布しないで」の帯を出さない
  assert.ok(html.includes("集計だけの版です"));
});

test("レポートの確かめ：id は前後の文字まで見て探す（a0001 が a00012 に当たらない）", async () => {
  const { hasToken } = await import("../src/reportGuard.ts");
  assert.ok(hasToken("番号 a0001 の声", "a0001"));
  assert.ok(!hasToken("番号 a00012 の声", "a0001"));
  assert.ok(hasToken("(survey#12)", "survey#12"));
});

test("設定：古い名前（vpg.candidate.config.json）を、完全なパスで渡されても今の名前で読む", async () => {
  const { loadConfig } = await import("../src/config.ts");
  const { resolve } = await import("node:path");
  assert.equal(loadConfig(resolve("vpg.candidate.config.json")).embedding.model, loadConfig("vpg.config.json").embedding.model);
  assert.equal(loadConfig(resolve("vpg.candidate-api.config.json")).embedding.model, loadConfig("vpg.api.config.json").embedding.model);
});

test("レポートの確かめ：声の途中の一文を写したら当たる。3件以上の声に出る言い回しは数えない。短い声は文全体で見る", () => {
  const voices = [
    { id: "a1", text: "先月会社が倒産して仕事がなくなりました。次の仕事が見つかるまでの生活費が心配です。" },
    { id: "a2", text: "どこに相談すればいいのか分かりません。息子が半年くらい学校に行けていません。" },
    { id: "a3", text: "どこに相談すればいいのか分かりません。母が転んでから一人で買い物ができません。" },
    { id: "a4", text: "どこに相談すればいいのか分かりません。家賃を二か月払えていません。" },
    { id: "a5", text: "保育園の申し込み方が分からない" },
  ];
  assert.deepEqual(findWindowLeaks("<p>声の例：次の仕事が見つかるまでの生活費が心配です。</p>", voices), ["a1"]);
  assert.deepEqual(findWindowLeaks("<p>どこに相談すればいいのか分かりません。という声が多い</p>", voices), []);
  assert.deepEqual(findWindowLeaks("<p>保育園の申し込み方が分からない、という</p>", voices), ["a5"]);
  assert.deepEqual(findWindowLeaks("<p>失業と子育ての困りごとが 3 未満</p>", voices), []);
});
