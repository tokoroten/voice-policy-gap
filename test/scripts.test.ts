import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import { Embedder } from "../src/embed.ts";
import { parseCsv, toCsv } from "../scripts/lib/csv.ts";

test("CSV：カンマ・引用符・改行を含むセルが、書いて読むと元に戻る（Excel 向けの BOM 付き）", () => {
  const rows = [["番号", "困りごと", "メモ"], [1, '家賃が「払えない」, 来月', "1行目\n2行目"], [2, '引用符 "あり"', ""]];
  const text = toCsv(rows);
  assert.ok(text.startsWith("﻿"));
  assert.deepEqual(parseCsv(text.replace(/^﻿/, "")), rows.map((r) => r.map(String)));
});

test("埋め込み：量子化モデルは1件ずつ計算する（組み合わせで結果が変わるため）。fp32 はまとめてよい", () => {
  const e = (dtype: string, batchSize?: number) => new Embedder({ embedding: { model: "m", dtype, e5Prefix: false, batchSize } } as unknown as Config);
  assert.equal(e("q8").batchSize, 1);
  assert.equal(e("q4").batchSize, 1);
  assert.equal(e("fp32").batchSize, 32);
  assert.equal(e("q8", 8).batchSize, 8);
});

test("正解の読み込み：正解の形でないファイルが型に入っていたら止める。同じ id が2つのファイルにあっても止める", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { loadGold } = await import("../scripts/lib/gold.ts");
  const d = mkdtempSync(join(tmpdir(), "gold-"));
  const g = (id: string) => ({ id, policy_relevant: true, fits: [] });
  writeFileSync(join(d, "gold-1.json"), JSON.stringify([g("a#1"), g("a#2")]));
  assert.equal(loadGold(join(d, "gold-*.json")).gold.size, 2);
  writeFileSync(join(d, "gold-input.json"), JSON.stringify([{ id: "a#1", text: "入力の一覧" }]));
  assert.throws(() => loadGold(join(d, "gold-*.json")), /正解の形/);
  const d2 = mkdtempSync(join(tmpdir(), "gold-"));
  writeFileSync(join(d2, "gold-1.json"), JSON.stringify([g("a#1")]));
  writeFileSync(join(d2, "gold-2.json"), JSON.stringify([g("a#1")]));
  assert.throws(() => loadGold(join(d2, "gold-*.json")), /2つのファイル/);
  assert.throws(() => loadGold(join(d2, "none-*.json")), /見つかりません/);
});

test("Wiki のベクトル：版の写しから作るときの既定の置き場所は policy_wiki_vectors/<版>", async () => {
  const { join } = await import("node:path");
  const { vectorsDirFor, VECTORS_DIR } = await import("../agent/tools/wiki-vectors.ts");
  assert.equal(vectorsDirFor(join("agent", "policy_wiki_snapshots", "2026-11-28-abc")), join(VECTORS_DIR, "2026-11-28-abc"));
  assert.equal(vectorsDirFor(join("agent", "policy_wiki")), VECTORS_DIR);
});

test("「合う」の基準：prompts/fit_criteria.md の行が、判定（judge_v9）と正解づけ（gold_brief）にそのまま入っている", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const read = (f: string) => readFileSync(f, "utf-8").replace(/\r/g, "");
  const lines = read("prompts/fit_criteria.md").split("\n").filter((l) => /^\s*- /.test(l)).map((l) => l.trim());
  assert.ok(lines.length >= 10);
  for (const f of ["prompts/judge_v9.txt", "prompts/judge_v9h.txt", "prompts/gold_brief.md"]) {
    const t = read(f);
    assert.deepEqual(lines.filter((l) => !t.includes(l.replace(/^- /, ""))), [], f);
  }
});

test("npm の見張り：npm run で回す道具の引数の名前が、scripts/lib/npm-guard.cjs の一覧に全部ある（PowerShell で「--」が落ちたとき止めるため）", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { OPTIONS } = createRequire(import.meta.url)("../scripts/lib/npm-guard.cjs") as { OPTIONS: string[] };
  const pkg = JSON.parse(readFileSync("package.json", "utf-8")) as { scripts: Record<string, string> };
  const npmOwn = new Set(["force", "json", "help"]);
  const missing: string[] = [];
  for (const cmd of Object.values(pkg.scripts)) {
    const m = /--require \.\/scripts\/lib\/npm-guard\.cjs (\S+\.ts)/.exec(cmd);
    if (!m) continue;
    if (!existsSync(m[1]!)) continue; // 配布物に入らない道具（build-release など）
    const src = readFileSync(m[1]!, "utf-8");
    // 引数の定義は parseArgs(...) の中だけを見る（JSON スキーマの { type: "string" } を拾わない）
    const argSrc = [...src.matchAll(/parseArgs\(([\s\S]*?)\);/g)].map((x) => x[1]).join("\n") || src;
    const names = [...argSrc.matchAll(/"?([a-z][a-z-]*)"?: \{ type: "(?:string|boolean)"/g), ...src.matchAll(/argv\.includes\("--([a-z-]+)"\)|argv\.indexOf\("--([a-z-]+)"\)/g)].map((x) => x[1] ?? x[2]!);
    for (const n of names) if (n && !npmOwn.has(n) && !OPTIONS.includes(n)) missing.push(`${m[1]}: --${n}`);
  }
  assert.deepEqual(missing, []);
});
