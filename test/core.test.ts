import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { parseCsv } from "../src/ingest.ts";
import { categorize } from "../src/judge.ts";
import { ConfidentialBlocked, Llm, LlmCache, Refusal } from "../src/llm.ts";
import { VectorIndex, rrf } from "../src/search.ts";
import type { CandidateJudgment } from "../src/types.ts";
import { fill } from "../src/util.ts";

const j = (content_fit: CandidateJudgment["content_fit"], eligibility: CandidateJudgment["eligibility"]): CandidateJudgment => ({ id: "x", content_fit, eligibility, failed_requirements: [], reason: "" });
const cat = (js: CandidateJudgment[], policy_relevant = true, unaware = false) => categorize({ judgments: js, policy_relevant, unaware });

test("区分：中身のある制度が合い、要件も満たせば該当（知らない表現があれば ③）", () => {
  assert.equal(cat([j("yes", "ok")]), "該当");
  assert.equal(cat([j("yes", "ok")], true, true), "③");
  assert.equal(cat([j("yes", "unknown")]), "該当（要件不明）");
});

test("区分：内容は合うがすべて要件で外れれば ②。一部でも使える制度があれば一部該当", () => {
  assert.equal(cat([j("yes", "ng"), j("partial", "ng")]), "②");
  assert.equal(cat([j("yes", "ng"), j("partial", "ok")]), "一部該当");
  assert.equal(cat([j("partial", "unknown")]), "一部該当");
});

test("区分：話を聞く窓口しかなければ ①、何もなければ ①、私的な悩みは対象外", () => {
  assert.equal(cat([j("listen_only", "ok"), j("no", "unknown")]), "①（話を聞く窓口のみ）");
  assert.equal(cat([j("no", "unknown")]), "①");
  assert.equal(cat([j("listen_only", "ok")], false), "対象外（私的な悩み）");
  // 私的な悩みと判断されても、中身のある制度が合えばそちらを優先する
  assert.equal(cat([j("yes", "ok")], false), "該当");
});

test("RRF：複数の経路で上位に来た制度が上に来る", () => {
  const f = rrf({ program: [{ pid: "a", score: 0.9, hit: 0 }, { pid: "b", score: 0.8, hit: 1 }], rhyde: [{ pid: "b", score: 0.9, hit: 2 }, { pid: "a", score: 0.7, hit: 3 }], hyde: [{ pid: "b", score: 0.9, hit: 4 }] }, ["program", "rhyde", "hyde"]);
  assert.deepEqual(f.map((x) => x.pid), ["b", "a"]);
  assert.equal(f[0]!.routes.hyde!.rank, 1);
});

test("ベクトル検索：制度ごとに最大の類似度を取り、種類で絞る", () => {
  const ix = new VectorIndex([{ pid: "a", kind: "program" }, { pid: "a", kind: "plain" }, { pid: "b", kind: "program" }], new Float32Array([1, 0, 0, 1, 0.6, 0.8]), 2);
  const q = new Float32Array([0, 1]);
  assert.deepEqual(ix.search(q, ["program", "plain"]).map((r) => r.pid), ["a", "b"]);
  assert.deepEqual(ix.search(q, ["program"]).map((r) => r.pid), ["b", "a"]);
});

test("CSV：引用符の中のカンマ・改行・二重引用符", () => {
  const rows = parseCsv('id,text\r\n1,"こんにちは、\n""困って""います"\n2,ふつう\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.text, 'こんにちは、\n"困って"います');
  assert.equal(rows[1]!.id, "2");
});

test("テンプレート：値のない {name} は残す", () => {
  assert.equal(fill("{a}と{b}", { a: "x" }), "xと{b}");
});

test("秘匿データは許可されていないプロバイダに送らない（呼び出す前に止める）", async () => {
  const config = loadConfig("config/legacy/vpg.v0.config.json");
  const dir = mkdtempSync(join(tmpdir(), "vpg-"));
  const llm = new Llm(config, new LlmCache({ shared: dir, private: dir }));
  await assert.rejects(llm.call({ stage: "hyde", prompt: "x", sensitivity: "confidential", bucket: "private", cacheInput: "x", promptVersion: "t" }), ConfidentialBlocked);
  assert.equal(llm.calls, 0);
});

test("キャッシュ：同じ入力は呼び出さずに返し、拒否もキャッシュから再現する", async () => {
  const config = loadConfig("config/legacy/vpg.v0.config.json");
  const dir = mkdtempSync(join(tmpdir(), "vpg-"));
  const cache = new LlmCache({ shared: dir, private: dir });
  const model = config.llm.hyde.model;
  cache.set("hyde", "private", LlmCache.key(model, "t", "a"), { value: "案内文", model });
  cache.set("hyde", "private", LlmCache.key(model, "t", "b"), { refusal: "general_harms" });
  const llm = new Llm(config, cache);
  const r = await llm.call<string>({ stage: "hyde", prompt: "x", sensitivity: "public", bucket: "private", cacheInput: "a", promptVersion: "t" });
  assert.equal(r.value, "案内文");
  assert.equal(r.cached, true);
  await assert.rejects(llm.call({ stage: "hyde", prompt: "x", sensitivity: "public", bucket: "private", cacheInput: "b", promptVersion: "t" }), Refusal);
  assert.equal(llm.calls, 0);
});

test("要件の壁：同じ声の困りごとが同じ制度で外れても、声は1回と数える", async () => {
  const { summarize } = await import("../src/aggregate.ts");
  const jj = (e: CandidateJudgment["eligibility"]): CandidateJudgment => ({ id: "p", content_fit: "yes", eligibility: e, failed_requirements: ["15〜49歳"], reason: "" });
  const r = (id: string, voiceId: string, e: CandidateJudgment["eligibility"]) => ({ id, voiceId, unit: { text: "", context: "", link: "", policy_relevant: true }, category: "②" as const, judgments: [jj(e)], searched: 10, candidates: [] });
  const ix = { byId: new Map([["p", { name: "制度P" }]]) } as never;
  const s = summarize([r("a#1", "a", "ng"), r("a#2", "a", "ng"), r("b#1", "b", "ng"), r("c#1", "c", "ok")], ix);
  const w = s.requirementWalls[0]!;
  assert.equal(w.count, 2);
  assert.equal(w.pairs, 3);
  assert.equal(w.fitPairs, 4);
  assert.deepEqual(w.voiceIds, ["a", "b"]);
});

test("RRF：経路の重みで順位が変わる", () => {
  const r = { program: [{ pid: "a", score: 0.9, hit: 0 }, { pid: "b", score: 0.8, hit: 1 }], hyde: [{ pid: "b", score: 0.9, hit: 2 }, { pid: "a", score: 0.7, hit: 3 }] };
  assert.equal(rrf(r, ["program", "hyde"], 60, { program: 2 })[0]!.pid, "a");
  assert.equal(rrf(r, ["program", "hyde"], 60, { program: 0.25 })[0]!.pid, "b");
});

test("思考を切る指定：Sonnet 5.5 は between_tools、Haiku 5.5 は disabled", async () => {
  const { thinkingOff } = await import("../src/llm.ts");
  assert.deepEqual(thinkingOff("claude-sonnet-5-5"), { type: "between_tools" });
  assert.deepEqual(thinkingOff("claude-haiku-5-5"), { type: "disabled" });
  assert.throws(() => thinkingOff("claude-opus-5-5"));
});

test("判定 v5：指示と制度の一覧を固定の前置き（system）にし、候補は id だけ渡す", async () => {
  const { judgeOnce } = await import("../src/judge.ts");
  const config = loadConfig("config/legacy/vpg.v0.config.json");
  config.judge = { style: "v5" };
  config.prompts.judge = { file: "x", version: "v5", text: "指示 {expert}\n## 制度の一覧\n{catalog}\n<<<USER>>>\n## 困りごと\n{voice}\n## 候補\n{candidates}\n" };
  const prog = (id: string) => ({ id, name: `制度${id}`, summary: `本文${id}`, requirements: [], sources: [] }) as never;
  const catalog = [prog("b"), prog("a"), prog("c")];
  const reqs: { prompt: string; system?: string; cacheInput: string }[] = [];
  const llm = { call: async (r: { prompt: string; system?: string; cacheInput: string }) => { reqs.push(r); return { value: { needs: "", policy_relevant: true, unaware: true, unaware_quote: "ない引用", judgments: [{ id: "a", content_fit: "yes", eligibility: "ok", failed_requirements: [], deciding: [], reason: "" }, { id: "zz", content_fit: "yes", eligibility: "ok", failed_requirements: [], deciding: [], reason: "" }, { id: "a", content_fit: "no", eligibility: "unknown", failed_requirements: [], deciding: [], reason: "" }], unmet_need: "" }, model: "m", cached: false }; } } as never;
  const r = await judgeOnce("家賃が払えない", [catalog[1]!, catalog[2]!], "public", "private", config, llm, catalog);
  assert.ok(reqs[0]!.system!.includes("本文a") && reqs[0]!.system!.includes("本文b"));
  assert.ok(reqs[0]!.system!.indexOf("本文a") < reqs[0]!.system!.indexOf("本文b"));
  assert.ok(!reqs[0]!.prompt.includes("本文a"));
  assert.ok(reqs[0]!.prompt.includes("- a（制度a）") && reqs[0]!.prompt.includes("- c（制度c）"));
  // 候補にない id と、2回目の同じ id は捨てる。引用が文章にない unaware は認めない
  assert.deepEqual(r.out.judgments.map((j) => j.id), ["a"]);
  assert.equal(r.out.unaware, false);
});

test("バッチ：呼び出しをためて1つのバッチで送り、結果を呼び出しごとに返す（拒否も扱う）", async () => {
  const config = loadConfig("config/legacy/vpg.v0.config.json");
  const dir = mkdtempSync(join(tmpdir(), "vpg-"));
  const cache = new LlmCache({ shared: dir, private: dir });
  const sent: { custom_id: string; params: { messages: { content: string }[]; fallbacks?: unknown } }[][] = [];
  const msg = (text: string, stop = "end_turn") => ({ model: "m", stop_reason: stop, stop_details: stop === "refusal" ? { category: "cyber" } : null, content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } });
  const client = { beta: { messages: { batches: {
    create: async (b: { requests: typeof sent[number] }) => { sent.push(b.requests); return { id: "b1", processing_status: "in_progress", request_counts: {} }; },
    retrieve: async () => ({ id: "b1", processing_status: "ended", request_counts: { processing: 0, succeeded: 2, errored: 0 } }),
    results: async () => (async function* () {
      for (const r of sent[0]!) yield { custom_id: r.custom_id, result: { type: "succeeded", message: r.params.messages[0]!.content === "拒否して" ? msg("", "refusal") : msg(`答え:${r.params.messages[0]!.content}`) } };
    })(),
  } } } } as never;
  const llm = new Llm(config, cache, { batch: true, batchIdleMs: 10, batchPollMs: 1, client });
  const req = (p: string) => llm.call<string>({ stage: "hyde", prompt: p, sensitivity: "public", bucket: "shared", cacheInput: p, promptVersion: "t" });
  const [a, b] = await Promise.allSettled([req("家賃"), req("拒否して")]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.length, 2);
  assert.equal(sent[0]![0]!.params.fallbacks, undefined);
  assert.equal(a.status === "fulfilled" && a.value.value, "答え:家賃");
  assert.ok(b.status === "rejected" && b.reason instanceof Refusal);
  assert.equal(llm.usage.input, 20);
});

test("制度のチャンキング：原文に無い引用は捨て、要件を番号で単位に割り当て、文脈を足す", async () => {
  const { chunkPrograms, chunkText } = await import("../src/chunk.ts");
  const config = loadConfig("config/legacy/vpg.v0.config.json");
  config.prompts.chunk = { file: "x", version: "c1", text: "{name}\n{requirements}" };
  const p = { id: "p", name: "職場の調停", summary: "パワハラの調停と、パートの待遇の調停。", body: "パワハラの紛争を調停する。パートの待遇差を調停する。", requirements: [{ field: "other", operator: "text", raw_text: "紛争の当事者である労働者" }, { field: "employment", operator: "in", raw_text: "申請時点でパート・有期雇用労働者" }], sources: [] } as never;
  const units = [
    { title: "パワハラの調停", context: "パワハラを受けた労働者", quotes: ["パワハラの紛争を調停する。", "作り話の文"], requirements: [1, 1, 9] },
    { title: "パートの待遇", context: "パート・有期の労働者", quotes: ["パートの待遇差を調停する"], requirements: [1, 2] },
    { title: "無い支援", context: "", quotes: ["どこにも無い"], requirements: [] },
  ];
  const llm = { call: async () => ({ value: { units }, model: "m", cached: false }) } as never;
  const r = await chunkPrograms([p], config, llm);
  const cs = r.chunks.p!;
  assert.equal(cs.length, 2);
  assert.equal(r.quoteRejected, 2);
  assert.equal(r.unitDropped, 1);
  assert.deepEqual(cs[0]!.quotes, ["パワハラの紛争を調停する。"]);
  assert.deepEqual(cs[0]!.requirements, [0]);
  assert.deepEqual(cs[1]!.requirements, [0, 1]);
  const t = chunkText(p, cs[0]!);
  assert.ok(t.startsWith("制度: 職場の調停") && t.includes("この部分: パワハラの調停") && !t.includes("パート・有期雇用労働者"));
});

test("判定 v5：制度の一覧が大きすぎれば（catalog: auto）、候補の文章を毎回の入力に入れる（judgeDirect）", async () => {
  const { judgeOnce, useCatalog } = await import("../src/judge.ts");
  const config = loadConfig("config/legacy/vpg.v0.config.json");
  config.prompts.judge = { file: "x", version: "v5", text: "指示\n{catalog}\n<<<USER>>>\n{voice}\n{candidates}\n" };
  config.prompts.judgeDirect = { file: "y", version: "v5d", text: "直渡しの指示 {expert}\n<<<USER>>>\n困りごと {voice}\n候補\n{candidates}\n" };
  const prog = (id: string) => ({ id, name: `制度${id}`, summary: "本文".repeat(50), requirements: [{ field: "age", operator: "le", raw_text: `要件${id}` }], sources: [] }) as never;
  const catalog = [prog("a"), prog("b"), prog("c")];
  config.judge = { style: "v5", catalog: "auto", catalogMaxTokens: 1_000_000 };
  assert.equal(useCatalog(config, catalog), true);
  config.judge = { style: "v5", catalog: "auto", catalogMaxTokens: 10 };
  assert.equal(useCatalog(config, catalog), false);
  const reqs: { prompt: string; system?: string; promptVersion: string }[] = [];
  const llm = { call: async (r: { prompt: string; system?: string; promptVersion: string }) => { reqs.push(r); return { value: { needs: "", policy_relevant: true, unaware: false, unaware_quote: "", judgments: [{ id: "b", content_fit: "yes", eligibility: "ok", failed_requirements: [], deciding: [], reason: "" }], unmet_need: "" }, model: "m", cached: false }; } } as never;
  await judgeOnce("困った", [catalog[1]!], "public", "private", config, llm, catalog);
  assert.ok(reqs[0]!.system!.startsWith("直渡しの指示") && !reqs[0]!.system!.includes("要件a"));
  assert.ok(reqs[0]!.prompt.includes("要件b") && !reqs[0]!.prompt.includes("要件a"));
  assert.equal(reqs[0]!.promptVersion, "v5d");
});

test("設定：プロンプトの改行が CRLF（Windows で取り出したとき）でも、LF に揃えて読み、判定の区切りが見つかる", () => {
  const dir = mkdtempSync(join(tmpdir(), "vpg-crlf-"));
  mkdirSync(join(dir, "prompts"));
  const raw = JSON.parse(readFileSync("vpg.config.json", "utf-8"));
  if (typeof raw.reverseHyde?.personas === "string") raw.reverseHyde.personas = resolve(raw.reverseHyde.personas);
  for (const v of Object.values(raw.prompts) as { file: string }[]) {
    const to = join(dir, "prompts", basename(v.file));
    writeFileSync(to, readFileSync(v.file, "utf-8").replace(/\r?\n/g, "\r\n"), "utf-8");
    v.file = to;
  }
  writeFileSync(join(dir, "vpg.config.json"), JSON.stringify(raw), "utf-8");
  const c = loadConfig(join(dir, "vpg.config.json"));
  for (const [k, p] of Object.entries(c.prompts)) assert.ok(!p!.text.includes("\r"), `${k} に CR が残っている`);
  const withUser = Object.values(c.prompts).filter((p) => p!.text.includes("<<<USER>>>"));
  assert.ok(withUser.length > 0);
  for (const p of withUser) assert.ok(p!.text.includes("<<<USER>>>\n"));
});
