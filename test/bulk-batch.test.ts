// 大量の声の照合の LLM の呼び先（agent/tools/bulk-batch.ts）。偽の fetch で、OpenAI 系の流れを確かめる（ネットワークには出ない）
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callJson, runBatch, useLlm } from "../agent/tools/bulk-batch.ts";

const SCHEMA = { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } } } } };
const LOOSE = { type: "object", required: ["items"], properties: { items: { type: "array" } } };

function dirWith(inputs: Record<string, string>) {
  const d = mkdtempSync(join(tmpdir(), "vpg-batch-"));
  for (const [n, t] of Object.entries(inputs)) writeFileSync(join(d, `${n}.input.jsonl`), t);
  return d;
}
const job = (d: string, extra: Partial<Parameters<typeof runBatch>[0]> = {}) => ({ inDir: d, outDir: d, model: "m-test", instructions: "指示", schema: SCHEMA, toAnswer: (x: { items: unknown[] }) => x.items, ...extra });
const chat = (content: string, finish = "stop", usage = { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 400 } }) => ({ choices: [{ message: { content }, finish_reason: finish }], usage });
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });

test("呼び先：OpenAI 互換で Batch API が無いときは、普通の呼び出しを並列で回し、答えと費用を書く（単価は設定から）", async () => {
  process.env.VPG_TEST_KEY = "k";
  const d = dirWith({ a: '{"id":"1"}\n', b: '{"id":"2"}\n', c: '{"id":"3"}\n' });
  const bodies: Record<string, unknown>[] = [], auth: string[] = [];
  useLlm({ provider: "openai-compatible", baseURL: "http://x/v1/", apiKeyEnv: "VPG_TEST_KEY", prices: { "m-test": { input: 1, output: 10, cacheRead: 0.1 } } }, {
    pollMs: 1,
    fetch: (async (url: string, init: RequestInit) => {
      assert.equal(url, "http://x/v1/chat/completions");
      auth.push(String((init.headers as Record<string, string>).authorization));
      const b = JSON.parse(String(init.body)) as { messages: { content: string }[] };
      bodies.push(b);
      if (b.messages[1]!.content.includes('"3"')) return json(chat("", "content_filter"));
      return json(chat('{"items":[{"id":"ok"}]}'));
    }) as typeof fetch,
  });
  const r = await runBatch(job(d));
  assert.equal(r.provider, "openai-compatible");
  assert.equal(r.answers, 2);
  assert.equal(r.failed, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(d, "a.answer.json"), "utf8")), [{ id: "ok" }]);
  assert.equal(JSON.parse(readFileSync(join(d, "_failed.json"), "utf8")).c, "refusal");
  assert.ok(auth.every((a) => a === "Bearer k"));
  // openai-compatible の既定は max_tokens。strict は、スキーマが条件を満たすときだけ true
  assert.equal((bodies[0] as { max_tokens?: number }).max_tokens, 24000);
  assert.equal((bodies[0] as { response_format: { json_schema: { strict: boolean } } }).response_format.json_schema.strict, true);
  // 3回分：入力 600×1 + キャッシュ 400×0.1 + 出力 100×10 = 1640 → 1回 0.00164 ドル
  assert.equal(r.costUSD, +(3 * 0.00164).toFixed(3));
  assert.equal(r.unpricedCalls, 0);
  delete process.env.VPG_TEST_KEY;
});

test("呼び先：OpenAI の Batch API（ファイルを送る → バッチを作る → 待つ → 答えのファイルを取る）。指示を変えたら、古いバッチの答えを使わない", async () => {
  process.env.OPENAI_API_KEY = "k";
  const d = dirWith({ a: '{"id":"1"}\n', b: '{"id":"2"}\n' });
  let polls = 0, created = 0;
  const sent: { custom_id: string; url: string; body: Record<string, unknown> }[][] = [];
  useLlm({ provider: "openai" }, {
    pollMs: 1,
    fetch: (async (url: string, init: RequestInit) => {
      const path = url.replace("https://api.openai.com/v1", "");
      if (path === "/files" && init.method === "POST") {
        const f = (init.body as FormData).get("file") as Blob;
        sent.push((await f.text()).trim().split("\n").map((l) => JSON.parse(l)));
        return json({ id: `file-in-${sent.length}` });
      }
      if (path === "/batches" && init.method === "POST") { created++; return json({ id: `batch-${created}` }); }
      const m = path.match(/^\/batches\/(batch-\d+)$/);
      if (m) return json(++polls % 2 ? { status: "in_progress", request_counts: { total: 2, completed: 0, failed: 0 } } : { status: "completed", output_file_id: `out-${m[1]}`, error_file_id: null });
      const o = path.match(/^\/files\/out-batch-(\d+)\/content$/);
      if (o) {
        const reqs = sent[Number(o[1]) - 1]!;
        const cut = (q: { custom_id: string }) => q.custom_id === "b" && o[1] === "1"; // 1回目のバッチの b だけ、出力の上限で切れる
        return new Response(reqs.map((q) => JSON.stringify({ custom_id: q.custom_id, response: { status_code: 200, body: chat(cut(q) ? '{"items":' : '{"items":[{"id":"x"}]}', cut(q) ? "length" : "stop") }, error: null })).join("\n"));
      }
      throw new Error("想定していない呼び出し: " + init.method + " " + path);
    }) as typeof fetch,
  });
  const r1 = await runBatch(job(d));
  assert.equal(created, 1);
  assert.equal(sent[0]!.length, 2);
  assert.equal(sent[0]![0]!.url, "/v1/chat/completions");
  // openai の既定は max_completion_tokens。reasoning_effort は、設定で認めたときだけ送る
  assert.equal((sent[0]![0]!.body as { max_completion_tokens?: number }).max_completion_tokens, 24000);
  assert.equal("reasoning_effort" in sent[0]![0]!.body, false);
  assert.equal(r1.answers, 1);
  assert.equal(JSON.parse(readFileSync(join(d, "_failed.json"), "utf8")).b, "max_tokens");
  assert.equal(r1.unpricedCalls, 2); // 単価を書いていないモデルは「単価なし」と数える
  // 回し直す：答えの無い b だけを送り直す。前のバッチの b の答えは、指示が変わったので使わない
  const r2 = await runBatch(job(d, { instructions: "新しい指示", effort: "medium" }));
  assert.equal(created, 2);
  assert.deepEqual(sent[1]!.map((q) => q.custom_id), ["b"]);
  assert.equal(r2.answers, 2);
  assert.equal(JSON.parse(readFileSync(join(d, "_batches.json"), "utf8")).provider, "openai");
  delete process.env.OPENAI_API_KEY;
});

test("呼び先：Claude の既定のモデル名のまま他の呼び先には送らない。鍵が無ければ止まる。前の呼び先のバッチが残るフォルダでは止まる", async () => {
  const d = dirWith({ a: "{}\n" });
  useLlm({ provider: "openai" }, { fetch: (async () => { throw new Error("呼ばれないはず"); }) as typeof fetch });
  await assert.rejects(runBatch(job(d, { model: "claude-haiku-5-5" })), /Claude の既定/);
  useLlm({ provider: "openai", apiKeyEnv: "VPG_NO_SUCH_KEY" }, { fetch: (async () => { throw new Error("呼ばれないはず"); }) as typeof fetch });
  await assert.rejects(callJson({ model: "m-test", system: "s", user: "u", schema: SCHEMA }), /VPG_NO_SUCH_KEY/);
  useLlm({ provider: "openai" });
  writeFileSync(join(d, "_batches.json"), JSON.stringify({ ids: ["msgbatch_1"], usage: {}, costUSD: 0 }));
  process.env.OPENAI_API_KEY = "k";
  await assert.rejects(runBatch(job(d)), /anthropic に送ったバッチ/);
  delete process.env.OPENAI_API_KEY;
  assert.equal(existsSync(join(d, "a.answer.json")), false);
});

test("呼び先：1回の呼び出し（callJson）。strict の条件を満たさないスキーマは strict: false、json_object では指示文にスキーマを足す", async () => {
  const bodies: { response_format?: { type: string; json_schema?: { strict: boolean } }; messages: { content: string }[]; reasoning_effort?: string }[] = [];
  useLlm({ provider: "openai-compatible", baseURL: "http://x/v1", reasoningEffort: true }, { fetch: (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return json(chat('前置き {"items":[]} 後書き')); }) as typeof fetch });
  const r = await callJson<{ items: unknown[] }>({ model: "m-test", system: "s", user: "u", schema: LOOSE, thinking: true });
  assert.deepEqual(r.data, { items: [] });
  assert.equal(bodies[0]!.response_format!.json_schema!.strict, false);
  assert.equal(bodies[0]!.reasoning_effort, "high");
  useLlm({ provider: "openai-compatible", baseURL: "http://x/v1", jsonMode: "json_object" }, { fetch: (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return json(chat('{"items":[]}')); }) as typeof fetch });
  await callJson({ model: "m-test", system: "s", user: "u", schema: SCHEMA });
  assert.equal(bodies[1]!.response_format!.type, "json_object");
  assert.ok(bodies[1]!.messages[1]!.content.includes("JSON Schema"));
  useLlm(undefined);
});

test("呼び先：OpenRouter。既定で、データを保存しない・学習に使わない・構造化出力に対応する提供者だけに送る。費用は OpenRouter が返す額を使う", async () => {
  process.env.OPENROUTER_API_KEY = "k";
  const d = dirWith({ a: '{"id":"1"}\n' });
  const bodies: { provider?: Record<string, unknown> }[] = [];
  let url = "";
  useLlm({ provider: "openrouter" }, { pollMs: 1, fetch: (async (u: string, init: RequestInit) => { url = u; bodies.push(JSON.parse(String(init.body))); return json({ ...chat('{"items":[{"id":"x"}]}'), usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0123 } }); }) as typeof fetch });
  const r = await runBatch(job(d, { model: "anthropic/claude-haiku-5-5" }));
  assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
  assert.deepEqual(bodies[0]!.provider, { require_parameters: true, zdr: true, data_collection: "deny" });
  assert.equal(r.answers, 1);
  assert.equal(r.costUSD, 0.012);
  assert.equal(r.unpricedCalls, 0);
  // 機密でない声だけのとき、絞り込みを緩められる
  useLlm({ provider: "openrouter", openrouter: { zdr: false, only: ["openai"], allowFallbacks: false } }, { fetch: (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return json(chat('{"items":[]}')); }) as typeof fetch });
  await callJson({ model: "openai/gpt-x", system: "s", user: "u", schema: SCHEMA });
  assert.deepEqual(bodies[1]!.provider, { require_parameters: true, data_collection: "deny", only: ["openai"], allow_fallbacks: false });
  // Batch API は無い
  useLlm({ provider: "openrouter", batch: true });
  await assert.rejects(runBatch(job(dirWith({ b: "{}\n" }))), /Batch API がありません/);
  delete process.env.OPENROUTER_API_KEY;
});

test("呼び先：手元の LLM。文脈の長さが要る。入口とモデルを確かめる。収まらない依頼は送らない。並列の既定は 2。切られた疑いが続けば止まる", async () => {
  const d = dirWith({ a: '{"id":"1"}\n', b: '{"id":"2"}\n', long: JSON.stringify({ t: "あ".repeat(3000) }) + "\n" });
  // 文脈の長さが無ければ、送る前に止まる
  useLlm({ provider: "local" }, { fetch: (async () => { throw new Error("呼ばれないはず"); }) as typeof fetch });
  await assert.rejects(runBatch(job(d, { model: "qwen3:8b" })), /contextTokens/);
  // 入口が動いていない
  useLlm({ provider: "local", contextTokens: 8000 }, { fetch: (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch });
  await assert.rejects(runBatch(job(d, { model: "qwen3:8b" })), /ollama serve/);
  // モデルが無い
  useLlm({ provider: "local", contextTokens: 8000 }, { fetch: (async () => json({ data: [{ id: "gemma3:4b" }] })) as typeof fetch });
  await assert.rejects(runBatch(job(d, { model: "qwen3:8b" })), /ollama pull qwen3:8b/);
  // 普通に回る：長い入力は送らずに失敗に記し、ほかは答える。出力の上限は文脈の残りまで。費用は 0
  let active = 0, peak = 0;
  const sentMax: number[] = [];
  useLlm({ provider: "local", contextTokens: 6000 }, {
    pollMs: 1,
    fetch: (async (u: string, init: RequestInit) => {
      assert.ok(u.startsWith("http://localhost:11434/v1/"));
      if (u.endsWith("/models")) return json({ data: [{ id: "qwen3:8b" }] });
      const b = JSON.parse(String(init.body)) as { max_tokens: number; messages: { content: string }[] };
      sentMax.push(b.max_tokens);
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return json(chat('{"items":[{"id":"x"}]}', "stop", { prompt_tokens: 40, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } }));
    }) as typeof fetch,
  });
  const r = await runBatch(job(d, { model: "qwen3:8b" }));
  assert.equal(r.answers, 2);
  assert.match(JSON.parse(readFileSync(join(d, "_failed.json"), "utf8")).long, /文脈の長さを超える/);
  assert.equal(peak, 2);
  assert.ok(sentMax.every((m) => m < 6000));
  assert.equal(r.costUSD, 0);
  assert.equal(r.unpricedCalls, 0);
  // サーバーの文脈が設定より短く、入力が切られる（受け取った入力が見積もりよりずっと少ない）なら、3件で止まる
  const d2 = dirWith(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`v${i}`, JSON.stringify({ t: "い".repeat(800) }) + "\n"])));
  let calls = 0;
  useLlm({ provider: "local", contextTokens: 32000, concurrency: 1 }, {
    fetch: (async (u: string) => {
      if (u.endsWith("/models")) return json({ data: [{ id: "qwen3:8b" }] });
      calls++;
      return json(chat('{"items":[]}', "stop", { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } }));
    }) as typeof fetch,
  });
  await assert.rejects(runBatch(job(d2, { model: "qwen3:8b" })), /続けて3件/);
  assert.equal(calls, 3);
  assert.match(JSON.parse(readFileSync(join(d2, "_failed.json"), "utf8")).v0, /切られた疑い/);
  useLlm(undefined);
});
