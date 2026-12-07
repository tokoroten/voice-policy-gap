// HyDE（LLM が書く制度の案内文）を固定のファイルに書き出す。以後の analyze は --hyde でこれを読み、作り直さない。
// HyDE は実行のたびに揺れる（2026-11-27：キャッシュを分けて回すと、候補の並びが同じ困りごとは 1割強だけ）。
// 「橋で届く」を再現できるようにするため、比べる実行どうしで HyDE をそろえる。--units と一緒に使う
// usage: npx tsx scripts/freeze-hyde.ts <analyze の出力フォルダ> <書き出す先.json>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VoiceResult } from "../src/types.ts";
import { readJson, writeJson } from "../src/util.ts";
import { assertPrivateOut } from "../src/privateOut.ts";

const [run, out] = process.argv.slice(2);
if (!run || !out) throw new Error("usage: freeze-hyde.ts <run> <out.json>");
assertPrivateOut(out, "書き出す先", "data/local/units/<名前>.json");
const rs = readJson<VoiceResult[]>(join(run, "results.json"));
const map = Object.fromEntries(rs.filter((r) => r.hyde !== undefined).map((r) => [r.id, r.hyde ?? null]));
writeJson(out, map);
const hash = createHash("sha256").update(readFileSync(out)).digest("hex").slice(0, 12);
const n = Object.keys(map).length;
console.log(`HyDE ${n}件（案内文あり ${Object.values(map).filter((x) => x?.length).length}件）を書き出しました: ${out}（sha256 ${hash}）`);
