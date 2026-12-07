// 分割の結果（困りごと）を固定のファイルに書き出す。以後の analyze は --units でこれを読み、分割をやり直さない。
// 分割は実行のたびに揺れる（2026-11-27：同じ声でも文が同じ困りごとは 1割未満）。比べる実行どうしで分析の単位をそろえるため。
// usage: npx tsx scripts/freeze-units.ts <analyze の出力フォルダ> <書き出す先.json>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VoiceResult, VoiceUnit } from "../src/types.ts";
import { readJson, writeJson } from "../src/util.ts";
import { assertPrivateOut } from "../src/privateOut.ts";

const [run, out] = process.argv.slice(2);
if (!run || !out) throw new Error("usage: freeze-units.ts <run> <out.json>");
assertPrivateOut(out, "書き出す先", "data/local/units/<名前>.json");
const units: VoiceUnit[] = readJson<VoiceResult[]>(join(run, "results.json"))
  .filter((r) => r.unit)
  .map((r) => ({ id: r.id, voiceId: r.voiceId ?? r.id.split("#")[0]!, topic: r.topic, ...(r.unit as Omit<VoiceUnit, "id" | "voiceId" | "topic">) }));
writeJson(out, units);
const hash = createHash("sha256").update(readFileSync(out)).digest("hex").slice(0, 12);
console.log(`困りごと ${units.length}件（声 ${new Set(units.map((u) => u.voiceId)).size}件、制度の対象 ${units.filter((u) => u.policy_relevant).length}件）を書き出しました: ${out}（sha256 ${hash}）`);
