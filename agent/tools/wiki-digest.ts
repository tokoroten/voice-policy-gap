// 制度のページの要点だけを並べる（概念のページを書くとき、全体を見渡すため）。ページの本文は読まずに、
// 名前・場面・対象者・壁、支援の単位、要件の行、対象外の行だけを出す。引用が要るときは個々のページを読む。
// usage: npx tsx agent/tools/wiki-digest.ts [--out <ファイル>]
import { writeFileSync } from "node:fs";
import { asList, loadWiki, requirementLines } from "./wiki.ts";

const { pages } = loadWiki();
const out: string[] = [];
for (const p of pages.filter((x) => x.kind === "program").sort((a, b) => a.name.localeCompare(b.name))) {
  out.push(`## ${p.name}｜${p.meta.name}`);
  out.push(`場面: ${asList(p.meta.situations).join(" / ")}｜対象者: ${asList(p.meta.targets).join(" / ") || "（限定なし）"}｜壁: ${asList(p.meta.walls).join(" / ") || "（なし）"}｜${p.meta.status}`);
  for (const m of (p.sections.get("支援の単位") ?? "").matchAll(/^### \[(\d+)\]\s*(.+)$/gm)) out.push(`単位 [${m[1]}] ${m[2]}`);
  for (const r of requirementLines(p).reqs) out.push(`${r.id}｜${r.wall}｜${r.condition}｜単位 ${r.units.join(",") || "全"}`);
  for (const l of (p.sections.get("対象外と、別の制度") ?? "").split("\n").filter((x) => x.trim().startsWith("- "))) out.push(`対象外: ${l.trim().slice(2)}`);
  out.push("");
}
const text = out.join("\n");
const i = process.argv.indexOf("--out");
if (i > 0) { writeFileSync(process.argv[i + 1]!, text, "utf-8"); console.log(`要点を書き出しました: ${process.argv[i + 1]}（${text.length}字）`); }
else console.log(text);
