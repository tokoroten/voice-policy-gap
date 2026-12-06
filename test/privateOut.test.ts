// 声を含む出力の置き場所（src/privateOut.ts）
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertPrivateOut, privateOutProblem, REPO_ROOT } from "../src/privateOut.ts";

test("置き場所：リポジトリの中は data/local/ の下だけ。外（一時フォルダなど）はそのまま。認める場所を足せる", () => {
  assert.equal(privateOutProblem(join(REPO_ROOT, "data", "local", "runs", "x")), undefined);
  assert.equal(privateOutProblem(join(REPO_ROOT, "data", "local")), undefined);
  assert.equal(privateOutProblem(join(tmpdir(), "vpg-out")), undefined);
  assert.equal(privateOutProblem(join(REPO_ROOT, "agent", "results")), "agent/results");
  assert.equal(privateOutProblem(join(REPO_ROOT, "data", "localx")), "data/localx");
  assert.equal(privateOutProblem(join(REPO_ROOT, "agent", "data", "local", "x")), "agent/data/local/x");
  assert.ok(privateOutProblem(REPO_ROOT));
  assert.equal(privateOutProblem(join(REPO_ROOT, "agent", "voice_result", "r.html"), REPO_ROOT, ["data/local", "agent/voice_result"]), undefined);
  assert.throws(() => assertPrivateOut(join(REPO_ROOT, "results"), "--out", "--out data/local/runs/x"), /data\/local\/ の下/);
});
