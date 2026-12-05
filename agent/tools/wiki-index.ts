// policy wiki の目次（index.md）を作る（AGENTS.md 3.5）。手で書かない。
// 制度ごとに1行（名前・あらましの1文目・支援の単位・対象外）と、場面・対象者・壁のページの一覧。
// 判定のときの「ほかの制度との対比」に使うので、短く、毎回同じ並びにする。
// usage: npx tsx agent/tools/wiki-index.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { asList, loadWiki, WIKI_DIR } from "./wiki.ts";

const { pages } = loadWiki();
const firstSentence = (s: string) => { const t = s.replace(/\s+/g, " ").trim(); const i = t.indexOf("。"); return i >= 0 ? t.slice(0, i + 1) : t; };
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "ja");

const programs = pages.filter((p) => p.kind === "program").sort(byName);
const lines = [
  "# 制度の Wiki の目次",
  "",
  `道具（agent/tools/wiki-index.ts）が作った目次です。手で直さないでください。制度 ${programs.length}件。`,
  "",
  "## 制度",
];
for (const p of programs) {
  const units = [...(p.sections.get("支援の単位") ?? "").matchAll(/^### \[\d+\]\s*(.+)$/gm)].map((m) => m[1]!.trim());
  const excl = (p.sections.get("対象外と、別の制度") ?? "").split("\n").filter((l) => l.trim().startsWith("- ")).map((l) => l.trim().slice(2).replace(/\[\[([^\]]+)\]\]/g, "$1"));
  lines.push(`- [[${p.name}]] ${p.meta.name}｜${cut(firstSentence(p.sections.get("あらまし") ?? ""), 120)}｜支援: ${units.join("・") || "（なし）"}${excl.length ? `｜対象外: ${cut(excl.join("／"), 120)}` : ""}${p.meta.status === "要確認" ? "｜要確認" : ""}`);
}
for (const [kind, title] of [["situation", "場面（声の入口）"], ["target", "対象者"], ["wall", "壁の種類"]] as const) {
  const ps = pages.filter((p) => p.kind === kind).sort(byName);
  lines.push("", `## ${title}`);
  for (const p of ps) {
    const n = programs.filter((x) => asList(x.meta[kind === "situation" ? "situations" : kind === "target" ? "targets" : "walls"]).includes(p.name)).length;
    lines.push(`- [[${p.name}]]（制度 ${n}件）`);
  }
  if (!ps.length) lines.push("- （まだありません）");
}
writeFileSync(join(WIKI_DIR, "index.md"), lines.join("\n") + "\n", "utf-8");
console.log(`目次を作りました: ${join(WIKI_DIR, "index.md")}（制度 ${programs.length}件）`);
