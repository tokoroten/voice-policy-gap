// 名前（場面・対象者・壁の種類）の使われ方を数える（点検で名前のゆれをまとめるため）。
// usage: npx tsx agent/tools/wiki-vocab.ts
import { asList, loadWiki, requirementLines } from "./wiki.ts";

const { pages } = loadWiki();
const programs = pages.filter((p) => p.kind === "program");
const count = (xs: string[]) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}(${v})`).join(" ");
for (const k of ["situations", "targets", "walls"]) console.log(`${k}: ${count(programs.flatMap((p) => asList(p.meta[k])))}`);
console.log(`要件の行の壁: ${count(programs.flatMap((p) => requirementLines(p).reqs.map((r) => r.wall)))}`);
const reqs = programs.flatMap((p) => requirementLines(p).reqs);
console.log(`制度 ${programs.length}、支援の単位 ${programs.reduce((s, p) => s + [...(p.sections.get("支援の単位") ?? "").matchAll(/^### \[/gm)].length, 0)}、要件の行 ${reqs.length}、要確認 ${programs.filter((p) => p.meta.status === "要確認").length}`);
