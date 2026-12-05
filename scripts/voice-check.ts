// 声のファイルを、照合の前に点検する（AGENTS.md 規則 10）。声の文は表示しない。数と、問題のある声の id だけを出す。
// 見るもの：件数、空の声、id の重複、同じ文の重複、長さの分布、文の途中で終わる声の割合（切り取りの疑い）、
// 決まった長さでそろって切れている疑い、主題の列の有無、個人を特定しうる形（電話番号・メールアドレスの形）の数
// 2026-11-28 の受け入れ試験：試験の声が 400字ちょうどで切られていて、文の途中で終わっていた。エージェントは気づいたが、わざとかどうか分からないまま進めた。
//
// usage: npx tsx scripts/voice-check.ts <声のファイル> [--id-col id] [--text-col text] [--topic-col topic] [--encoding utf-8]
import { parseArgs } from "node:util";
import { loadVoices } from "../src/ingest.ts";

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { "id-col": { type: "string" }, "text-col": { type: "string" }, "topic-col": { type: "string" }, encoding: { type: "string" } } });
const file = positionals[0];
if (!file) throw new Error("usage: voice-check.ts <声のファイル> [--id-col id] [--text-col text] [--topic-col topic] [--encoding utf-8]");
const set = loadVoices(file, { sensitivity: "confidential", publishable: false, encoding: o.encoding, columns: { id: o["id-col"], text: o["text-col"], topic: o["topic-col"] } });
const V = set.voices;
if (!V.length) throw new Error(`声が1件もありません（列の名前が違うかもしれません。--text-col で指定する）: ${file}`);

const pct = (n: number) => `${((n / V.length) * 100).toFixed(0)}%`;
const ids = (xs: { id: string }[], n = 10) => xs.slice(0, n).map((x) => x.id).join(", ") + (xs.length > n ? ` ほか ${xs.length - n}件` : "");
const L = V.map((v) => v.text.length).sort((a, b) => a - b);
const q = (p: number) => L[Math.floor(p * (L.length - 1))]!;
// 文の終わり：句点・感嘆・疑問・閉じ括弧・省略記号・絵文字などで終わるか
const END = /[。．.！!？?」』）)…〜~ー笑wｗ\p{Extended_Pictographic}]\s*$/u;
const cut = V.filter((v) => !END.test(v.text));
// 同じ長さが多い（決まった字数で切った疑い）
const byLen = new Map<number, number>();
for (const n of L) byLen.set(n, (byLen.get(n) ?? 0) + 1);
const [topLen, topCount] = [...byLen.entries()].sort((a, b) => b[1] - a[1])[0]!;
const dupText = new Map<string, string[]>();
for (const v of V) (dupText.get(v.text) ?? dupText.set(v.text, []).get(v.text)!).push(v.id);
const dups = [...dupText.values()].filter((x) => x.length > 1);
const phone = V.filter((v) => /0\d{1,4}[-‐ー−]?\d{1,4}[-‐ー−]?\d{3,4}/.test(v.text));
const mail = V.filter((v) => /[\w.+-]+@[\w-]+\.[\w.]+/.test(v.text));
const short = V.filter((v) => v.text.length < 20);
const topics = new Set(V.map((v) => v.topic).filter(Boolean));

const warns: string[] = [];
console.log(`声のファイル: ${file}`);
console.log(`  件数 ${V.length}（空の行は数えない）。主題の列: ${topics.size ? `あり（${topics.size}種類）` : "なし"}`);
console.log(`  長さ（字）: 最小 ${L[0]}・中央 ${q(0.5)}・90% ${q(0.9)}・最大 ${L[L.length - 1]}`);
console.log(`  文の途中で終わる声: ${cut.length}件（${pct(cut.length)}）${cut.length ? `  id: ${ids(cut)}` : ""}`);
if (cut.length / V.length >= 0.2) warns.push(`声の ${pct(cut.length)} が文の途中で終わっています。声を作るときに字数で切った疑いがあります。切った声は、困りごとの分け方と判定が変わります。利用者に、切ってよいものかを確かめてください`);
if (topCount >= Math.max(3, V.length * 0.2)) warns.push(`${topCount}件（${pct(topCount)}）が同じ長さ ${topLen}字です。決まった字数で切っている疑いがあります`);
console.log(`  短い声（20字未満）: ${short.length}件${short.length ? `  id: ${ids(short)}` : ""}`);
console.log(`  同じ文の声: ${dups.length}組${dups.length ? `  id: ${dups.slice(0, 5).map((x) => x.join("=")).join(", ")}` : ""}`);
if (dups.length) warns.push("同じ文の声があります。重ねて数えないよう、利用者に、まとめてよいかを確かめてください");
console.log(`  電話番号の形: ${phone.length}件、メールアドレスの形: ${mail.length}件${phone.length + mail.length ? `  id: ${ids([...phone, ...mail])}` : ""}`);
if (phone.length + mail.length) warns.push("個人を特定しうる形（電話番号・メールアドレス）を含む声があります。匿名化が済んでいるか、利用者に確かめてください（公的な窓口の番号なら問題ない）");
console.log(warns.length ? `\n■ 確かめること\n${warns.map((w) => `- ${w}`).join("\n")}` : "\n問題は見つかりませんでした");
