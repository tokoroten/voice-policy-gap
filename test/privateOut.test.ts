// 声を含む出力の置き場所（src/privateOut.ts）
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertPrivateOut, isUnderRepo, privateOutProblem, REPO_ROOT } from "../src/privateOut.ts";

test("置き場所：リポジトリの中は data/local/ の下だけ。認める場所を足せる", () => {
  assert.equal(privateOutProblem(join(REPO_ROOT, "data", "local", "runs", "x")), undefined);
  assert.equal(privateOutProblem(join(REPO_ROOT, "data", "local")), undefined);
  assert.equal(privateOutProblem(join(REPO_ROOT, "agent", "results")), "agent/results");
  assert.equal(privateOutProblem(join(REPO_ROOT, "data", "localx")), "data/localx");
  assert.equal(privateOutProblem(join(REPO_ROOT, "agent", "data", "local", "x")), "agent/data/local/x");
  assert.ok(privateOutProblem(REPO_ROOT));
  assert.equal(privateOutProblem(join(REPO_ROOT, "agent", "voice_result", "r.html"), REPO_ROOT, ["data/local", "agent/voice_result"]), undefined);
  assert.throws(() => assertPrivateOut(join(REPO_ROOT, "results"), "--out", "--out data/local/runs/x"), /data\/local\/ の下/);
  assert.ok(isUnderRepo(join(REPO_ROOT, "agent", "voice_result", "a.html"), "agent/voice_result"));
  assert.ok(!isUnderRepo(join(REPO_ROOT, "agent", "voice_resultx", "a.html"), "agent/voice_result"));
});

test("置き場所：リポジトリの外は、data/local/private-dirs.txt に登録した場所の下だけ通す", () => {
  const root = mkdtempSync(join(tmpdir(), "vpg-root-"));
  const outside = mkdtempSync(join(tmpdir(), "vpg-out-"));
  assert.match(privateOutProblem(join(outside, "x"), root) ?? "", /private-dirs\.txt/);
  mkdirSync(join(root, "data", "local"), { recursive: true });
  writeFileSync(join(root, "data", "local", "private-dirs.txt"), `# 組織が認めた場所\n${outside}  # 共有のドライブ\n`);
  assert.equal(privateOutProblem(join(outside, "runs", "x"), root), undefined);
  assert.match(privateOutProblem(join(outside + "-other", "x"), root) ?? "", /private-dirs\.txt/);
});

test("置き場所：data/local/ の下でも、リンク（ジャンクション）で登録していない外の場所につながっていれば止める", () => {
  const root = mkdtempSync(join(tmpdir(), "vpg-root-"));
  const outside = mkdtempSync(join(tmpdir(), "vpg-elsewhere-"));
  mkdirSync(join(root, "data", "local"), { recursive: true });
  symlinkSync(outside, join(root, "data", "local", "linked"), "junction");
  assert.match(privateOutProblem(join(root, "data", "local", "linked", "x.json"), root) ?? "", /private-dirs\.txt/);
  assert.equal(privateOutProblem(join(root, "data", "local", "plain", "x.json"), root), undefined);
});
