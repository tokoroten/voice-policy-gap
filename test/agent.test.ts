import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { queueStatus, schemaErrors } from "../src/agentQueue.ts";
import type { Config } from "../src/config.ts";
import { Llm, LlmCache, Refusal, type LlmRequest } from "../src/llm.ts";
import { AgentPending, pool } from "../src/util.ts";

const config = { llm: { judge: { provider: "agent", model: "agent" }, concurrency: 2, providers: { agent: { type: "agent", allowConfidential: false } } }, limits: { maxLlmCallsPerRun: 10 } } as unknown as Config;
const schema = { type: "object", required: ["fit"], properties: { fit: { type: "string", enum: ["yes", "no"] } } };
const req = (input: string, sensitivity: "public" | "confidential" = "public"): LlmRequest => ({ stage: "judge", prompt: `判定して: ${input}`, system: "固定の前置き", schema, sensitivity, bucket: "private", cacheInput: input, promptVersion: "v9" });

test("エージェントへの依頼：答えが無ければ依頼を書き出して止まり、答えを書けば使う。形が違えば答え直しを待つ", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentq-"));
  const llm = new Llm(config, new LlmCache({ shared: join(dir, "c1"), private: join(dir, "c2") }), { agentQueue: dir });
  await assert.rejects(llm.call(req("a")), AgentPending);
  const task = readdirSync(dir).find((f) => f.endsWith(".task.json"))!;
  const t = JSON.parse(readFileSync(join(dir, task), "utf-8"));
  assert.ok(existsSync(join(dir, t.system_file)) && existsSync(join(dir, "README.md")));
  assert.equal(queueStatus(dir).pending, 1);
  writeFileSync(join(dir, t.answer_file), JSON.stringify({ fit: "maybe" }));
  await assert.rejects(llm.call(req("a")), AgentPending);
  assert.match(JSON.parse(readFileSync(join(dir, task), "utf-8")).rejected[0], /yes/);
  writeFileSync(join(dir, t.answer_file), "```json\n" + JSON.stringify({ fit: "yes" }) + "\n```");
  assert.deepEqual((await llm.call<{ fit: string }>(req("a"))).value, { fit: "yes" });
  assert.equal(queueStatus(dir).pending, 0);
  writeFileSync(join(dir, t.answer_file), JSON.stringify({ _refusal: "答えられない" }));
  await assert.rejects(llm.call(req("a")), Refusal);
});

test("エージェントへの依頼：allowConfidential の無い agent には、機密の声の依頼も書き出さない", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentq-"));
  const llm = new Llm(config, new LlmCache({ shared: join(dir, "c1"), private: join(dir, "c2") }), { agentQueue: dir });
  await assert.rejects(llm.call(req("b", "confidential")), /秘匿データ/);
  assert.equal(readdirSync(dir).filter((f) => f.endsWith(".task.json")).length, 0);
});

test("pool：答え待ちが出ても、ほかの項目の依頼を書き出してから止まる", async () => {
  const seen: number[] = [];
  await assert.rejects(pool([1, 2, 3, 4], 2, async (x) => { seen.push(x); if (x % 2) throw new AgentPending(1, "q"); return x; }), AgentPending);
  assert.deepEqual(seen.sort(), [1, 2, 3, 4]);
});

test("スキーマの簡単な検証：型、必須、列挙、配列の中", () => {
  const s = { type: "object", required: ["xs"], properties: { xs: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" }, n: { type: "integer" } } } } } };
  assert.deepEqual(schemaErrors(s, { xs: [{ id: "a", n: 1 }] }), []);
  assert.ok(schemaErrors(s, { xs: [{ n: 1.5 }] }).length >= 2);
  assert.ok(schemaErrors(s, {}).length === 1);
});
