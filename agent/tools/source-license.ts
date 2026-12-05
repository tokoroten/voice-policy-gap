// 原本の利用条件を区分する（AGENTS.md 4.4、6.4 の 3）。区分は 再配布可 / 引用のみ / 不明。
// - 出典の URL のドメインを source-licenses.json（この現場の設定）で引く。複数の出典があるときは、いちばん厳しい区分にする
// - 表に無いドメインは、原本の冒頭の「利用条件」の文から規則で決める。どちらでも決まらなければ「不明」
// - 冒頭（最初の「## 」か「---」の前）に「- 区分: …」を書く。データセットから書き出した原本（export-raw）には、
//   「- 原本の種類: データセット…」と「- 利用条件: …」も書く。何度回しても同じ結果になる
// usage: npx tsx agent/tools/source-license.ts [--dry-run]
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_DIR } from "./wiki.ts";

type Kubun = "再配布可" | "引用のみ" | "不明";
const RANK: Record<Kubun, number> = { 再配布可: 0, 不明: 1, 引用のみ: 2 };
const dry = process.argv.includes("--dry-run");
const confFile = join(AGENT_DIR, "source-licenses.json");
if (!existsSync(confFile)) throw new Error(`${confFile} がありません。ドメインごとの利用条件を書く設定です（中身が {"hosts": {}} でも動き、すべて「不明」になる。書き方の見本は examples/*/source-licenses.json）`);
const conf = JSON.parse(readFileSync(confFile, "utf-8")) as { hosts: Record<string, { 区分: Kubun; 利用条件: string }> };
const DATASET = "データセット（公式のページを要約・整理した文。公式のページの原文そのものではない）";

const fromText = (t: string): Kubun | undefined => {
  if (/^不明/.test(t)) return undefined;
  if (/政府標準利用規約|公共データ利用規約|PDL|第13条|転載フリー|CC BY/.test(t)) return "再配布可";
  if (/帰属|無断|禁止|引用の範囲|著作権法上認められ|許可なく|許諾/.test(t)) return "引用のみ";
  return undefined;
};

const rows: { file: string; kubun: Kubun; why: string }[] = [];
for (const dir of ["policy_processed", "policy_unprocessed"]) {
  for (const f of readdirSync(join(AGENT_DIR, dir)).filter((x) => x.endsWith(".md") && !x.includes("_調査") && !x.startsWith("README"))) {
    const path = join(AGENT_DIR, dir, f);
    const text = readFileSync(path, "utf-8");
    let lines = text.split(/\r?\n/);
    const end = lines.findIndex((l, i) => i > 0 && (l.startsWith("## ") || l.trim() === "---"));
    const head = lines.slice(0, end < 0 ? lines.length : end);
    const isDataset = head.some((l) => l.startsWith("- 原本の種類: データセット")) || (!head.some((l) => l.startsWith("- 利用条件:")) && lines.includes("## 出典"));
    const urls = isDataset
      ? lines.slice(lines.indexOf("## 出典")).join("\n").match(/https?:\/\/[^\s）)]+/g) ?? []
      : head.filter((l) => l.startsWith("- URL:")).flatMap((l) => l.match(/https?:\/\/[^\s）)]+/g) ?? []);
    const hosts = [...new Set(urls.map((u) => new URL(u).host))];
    const found = hosts.map((h) => ({ h, c: conf.hosts[h] }));
    const textLine = head.find((l) => l.startsWith("- 利用条件:"))?.replace("- 利用条件: ", "") ?? "";
    let kubun: Kubun;
    let why: string;
    if (found.length && found.every((x) => x.c)) {
      kubun = found.map((x) => x.c!.区分).sort((a, b) => RANK[b] - RANK[a])[0]!;
      why = found.map((x) => x.h).join(", ");
    } else if (!isDataset && fromText(textLine)) {
      kubun = fromText(textLine)!;
      why = "利用条件の文";
    } else {
      kubun = "不明";
      why = `表に無いドメイン: ${found.filter((x) => !x.c).map((x) => x.h).join(", ") || "（URL なし）"}`;
    }
    // 冒頭を書き直す（前に道具が書いた行は消してから書く）
    const keep = head.filter((l) => !l.startsWith("- 区分:") && !(isDataset && (l.startsWith("- 原本の種類:") || l.startsWith("- 利用条件:"))));
    let at = keep.length; while (at > 0 && keep[at - 1]!.trim() === "") at--;
    const add = [
      ...(isDataset ? [`- 原本の種類: ${DATASET}`, `- 利用条件: ${found.map((x) => `${x.h}: ${x.c ? x.c.利用条件 : "不明（表に無いドメイン）"}`).join(" ／ ") || "不明"}`] : []),
      `- 区分: ${kubun}`,
    ];
    const newHead = [...keep.slice(0, at), ...add, ...keep.slice(at)];
    lines = [...newHead, ...lines.slice(head.length)];
    const out = lines.join(text.includes("\r\n") ? "\r\n" : "\n");
    if (!dry && out !== text) writeFileSync(path, out, "utf-8");
    rows.push({ file: `${dir}/${f}`, kubun, why });
  }
}
const count = (k: Kubun) => rows.filter((r) => r.kubun === k).length;
console.log(`原本 ${rows.length}件：再配布可 ${count("再配布可")}、引用のみ ${count("引用のみ")}、不明 ${count("不明")}${dry ? "（書き込みなし）" : ""}`);
for (const r of rows.filter((x) => x.kubun !== "再配布可")) console.log(`- ${r.kubun}｜${r.file}｜${r.why}`);
