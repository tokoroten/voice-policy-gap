// 今の制度データ（data/programs/*.json）を、変更しない原本として policy_processed/<id>.md に書き出す（試作用）。
// Wiki のページの引用（「> 」で始まる行）は、この原本と照らし合わせる。
// usage: npx tsx agent/tools/export-raw.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_DIR } from "./wiki.ts";
import { loadPrograms } from "../../src/ingest.ts";

const out = join(AGENT_DIR, "policy_processed");
mkdirSync(out, { recursive: true });
const programs = loadPrograms(join(AGENT_DIR, "..", "data", "programs"));
for (const p of programs) {
  const lines = [
    `# ${p.name}`,
    "",
    `- id: ${p.id}`,
    `- 種類: ${p.kind ?? ""}`,
    `- 実施: ${p.issuer ?? ""}`,
    `- 根拠法令: ${p.legal_basis ?? ""}`,
    `- 地域: ${p.region ?? ""}`,
    `- 窓口: ${p.contact ?? ""}`,
    "",
    "## 概要", p.summary ?? "", "",
    "## 本文", p.body ?? "", "",
    "## 受けられる支援", p.benefits ?? "", "",
    "## 要件",
    ...p.requirements.map((r, i) => `${i + 1}. ${r.raw_text.replace(/\s+/g, " ")}`),
    "",
    "## 対象外", p.exclusions ?? "", "",
    "## 出典",
    ...p.sources.map((s) => `- ${s.title ?? ""} ${s.url}${s.fetched_at ? `（取得 ${s.fetched_at}）` : ""}`),
    "",
  ];
  writeFileSync(join(out, `${p.id}.md`), lines.join("\n"), "utf-8");
}
console.log(`原本 ${programs.length}件を ${out} に書き出しました`);
