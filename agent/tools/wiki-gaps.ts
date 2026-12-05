// 不足の候補を集める（AGENTS.md 4.4 の点検）。台帳（policy_requests.md）にまとめる前の、機械的な抜き出し。
// 1. Wiki の「データに無い」を含む行（どのページのどの節か）
// 2. 原本（policy_processed/）が触れている法令・制度・窓口の名前のうち、Wiki の制度の名前に無いもの
// 3. 要確認のページと、その「未確認・食い違い」の節
// usage: npx tsx agent/tools/wiki-gaps.ts [--out <ファイル>]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_DIR, loadWiki } from "./wiki.ts";

const { pages } = loadWiki();
const out: string[] = ["# 不足の候補（機械的な抜き出し）", ""];

out.push("## 1. 「データに無い」の行", "");
for (const p of pages) {
  for (const [sec, text] of p.sections) {
    for (const line of text.split("\n")) if (/データに無い|データにない/.test(line)) out.push(`- ${p.kind}:${p.name}｜${sec}｜${line.trim().replace(/^- /, "").slice(0, 200)}`);
  }
}

// 原本が触れている法令・制度・窓口の名前（「〜法」「〜制度」「〜手当」「〜年金」「〜センター」「〜窓口」など）
out.push("", "## 2. 原本が触れているが、Wiki に制度のページが無い名前", "");
const known = pages.filter((p) => p.kind === "program").map((p) => String(p.meta.name ?? ""));
const isKnown = (n: string) => known.some((k) => k.includes(n) || n.includes(k.replace(/（.*?）/g, "")));
const found = new Map<string, Set<string>>();
const src = join(AGENT_DIR, "policy_processed");
for (const f of readdirSync(src).filter((x) => x.endsWith(".md"))) {
  const t = readFileSync(join(src, f), "utf-8");
  for (const m of t.matchAll(/[\p{Script=Han}\p{Script=Katakana}ー・]{2,20}(?:法|制度|手当|年金|給付金|扶助|保険|センター|窓口|支援事業|相談所|委員会)/gu)) {
    const n = m[0];
    if (isKnown(n)) continue;
    (found.get(n) ?? found.set(n, new Set()).get(n)!).add(f.replace(/\.md$/, ""));
  }
}
for (const [n, ids] of [...found].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0], "ja"))) out.push(`- ${n}（${ids.size}）｜${[...ids].slice(0, 6).join(", ")}`);

out.push("", "## 3. 要確認のページ", "");
for (const p of pages.filter((x) => x.kind === "program" && x.meta.status === "要確認")) {
  const u = (p.sections.get("未確認・食い違い") ?? "").split("\n").filter((l) => l.trim().startsWith("- ")).map((l) => l.trim().slice(2, 140));
  out.push(`- ${p.name}｜${u.join(" ／ ")}`);
}

const text = out.join("\n") + "\n";
const i = process.argv.indexOf("--out");
if (i > 0) { writeFileSync(process.argv[i + 1]!, text, "utf-8"); console.log(`不足の候補を書き出しました: ${process.argv[i + 1]}（${text.split("\n").length}行）`); }
else console.log(text);
