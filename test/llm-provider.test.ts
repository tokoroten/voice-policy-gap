import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import { ConfidentialBlocked, Llm, LlmCache, parseJsonLoose } from "../src/llm.ts";

const baseConfig = (providers: Config["llm"]["providers"], provider = "local"): Config =>
  ({
    llm: { judge: { provider, model: "local-model", maxTokens: 100 }, providers, concurrency: 1 },
    limits: { maxLlmCallsPerRun: 10 },
  }) as unknown as Config;
const cache = () => { const d = mkdtempSync(join(tmpdir(), "vpg-")); return new LlmCache({ shared: d, private: d }); };
const req = (sensitivity: "public" | "confidential") => ({ stage: "judge" as const, prompt: "問い", system: "前置き", schema: { type: "object" }, sensitivity, bucket: "private" as const, cacheInput: `x-${sensitivity}`, promptVersion: "t1" });

test("openai-compatible：chat/completions を呼び、JSON を読み、鍵のヘッダーと URL を作る", async () => {
  process.env.TEST_LLM_KEY = "k-123";
  let seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> } | undefined;
  const fakeFetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    seen = { url, headers: init.headers, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ model: "local-model", choices: [{ message: { content: "```json\n{\"ok\": true}\n```" }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3 } }), { status: 200 });
  }) as unknown as typeof fetch;
  const cfg = baseConfig({ local: { allowConfidential: true, type: "openai-compatible", baseURL: "http://localhost:11434/v1/", apiKeyEnv: "TEST_LLM_KEY", apiKeyHeader: "api-key", query: { "api-version": "2026-01-01" } } });
  const llm = new Llm(cfg, cache(), { fetch: fakeFetch });
  const r = await llm.call<{ ok: boolean }>(req("confidential"));
  assert.deepEqual(r.value, { ok: true });
  assert.equal(seen!.url, "http://localhost:11434/v1/chat/completions?api-version=2026-01-01");
  assert.equal(seen!.headers["api-key"], "k-123");
  assert.equal((seen!.body.messages as { role: string }[])[0]!.role, "system");
  assert.equal((seen!.body.response_format as { type: string }).type, "json_schema");
  assert.equal(llm.usage.input, 12);
  // 単価の分からないモデルは費用に足さない
  assert.equal(llm.costUsd, 0);
  // 2回目はキャッシュから
  const r2 = await llm.call<{ ok: boolean }>(req("confidential"));
  assert.equal(r2.cached, true);
});

test("機密の声は、allowConfidential が false の提供者に送れない（ソフトウェアで強制）", async () => {
  const fakeFetch = (async () => { throw new Error("呼ばれてはいけない"); }) as unknown as typeof fetch;
  const llm = new Llm(baseConfig({ local: { allowConfidential: false, type: "openai-compatible", baseURL: "http://x/v1" } }), cache(), { fetch: fakeFetch });
  await assert.rejects(llm.call(req("confidential")), ConfidentialBlocked);
});

test("parseJsonLoose：前置きやコードの囲みがあっても JSON を取り出す", () => {
  assert.deepEqual(parseJsonLoose('結果です: {"a": 1} 以上'), { a: 1 });
  assert.deepEqual(parseJsonLoose('```json\n{"b": 2}\n```'), { b: 2 });
  assert.throws(() => parseJsonLoose("JSON なし"));
});
