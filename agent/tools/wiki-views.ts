// 人が読むための一覧のページ（policy_wiki/views/）を作る。Obsidian で policy_wiki/ を保管庫として開いて読む。
// 道具が作るページなので、手で直さない（直すのは正本のページ）。プラグイン（Dataview など）が無くても読める。
// - 壁の種類ごとの要件：壁 → 制度 → 要件の行（条件と単位）
// - 要確認の制度：要確認の制度と、その「未確認・食い違い」
// - データに無い行き先：概念のページの「データに無い」の行（漏れの候補。発見の層）
// - 不足の台帳：policy_requests.md の写し
// - 調べても制度が無かった行き先：「調査済み・公的な制度なし（REQ-…）」の行（本当の漏れの候補）
// - 原本の利用条件：policy_processed/ の原本の「区分」（再配布可 / 引用のみ / 不明）
// usage: npx tsx agent/tools/wiki-views.ts
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_DIR, loadWiki, requirementLines, WIKI_DIR } from "./wiki.ts";

const { pages } = loadWiki();
const programs = pages.filter((p) => p.kind === "program").sort((a, b) => a.name.localeCompare(b.name));
const dir = join(WIKI_DIR, "views");
mkdirSync(dir, { recursive: true });
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
const head = (title: string, note: string) => [`---`, `name: ${title}`, `kind: view`, `updated: ${today}`, `---`, `# ${title}`, "", `> [!note] 道具（agent/tools/wiki-views.ts）が作ったページです。手で直さないでください。${note}`, ""];
const write = (name: string, lines: string[]) => writeFileSync(join(dir, `${name}.md`), lines.join("\n") + "\n", "utf-8");

// 1. 壁の種類ごとの要件
{
  const byWall = new Map<string, string[]>();
  for (const p of programs) for (const r of requirementLines(p).reqs) (byWall.get(r.wall) ?? byWall.set(r.wall, []).get(r.wall)!).push(`| [[${p.name}\\|${String(p.meta.name).replace(/\|/g, "／")}]] | ${r.id} | ${r.condition.replace(/\|/g, "／")} | ${r.units.join(",") || "全"} |`);
  const lines = head("壁の種類ごとの要件", "要件の行（R番号）を、壁の種類ごとに並べています。");
  for (const [w, rows] of [...byWall].sort((a, b) => b[1].length - a[1].length)) {
    lines.push(`## [[${w}]]（${rows.length}）`, "", "| 制度 | 要件 | 条件 | 単位 |", "|---|---|---|---|", ...rows, "");
  }
  write("壁の種類ごとの要件", lines);
}

// 2. 要確認の制度
{
  const lines = head("要確認の制度", "原本から、条件そのものか、どの単位にかかるかが決められない要件のある制度です。");
  const ps = programs.filter((p) => p.meta.status === "要確認");
  lines.push(`${ps.length}件`, "");
  for (const p of ps) {
    lines.push(`## [[${p.name}\\|${p.meta.name}]]`, "", ...(p.sections.get("未確認・食い違い") ?? "").split("\n").filter((l) => l.trim().startsWith("- ")).map((l) => l.trim()), "");
  }
  write("要確認の制度", lines);
}

// 3. データに無い行き先（概念のページから）
{
  const lines = head("データに無い行き先", "壁や対象の外側の人の行き先が、制度のデータに無い行です。**発見の層の漏れの候補**で、件数として数えるものではありません。資料を探した結果は [[不足の台帳]] にあります。");
  for (const kind of ["wall", "target", "situation"] as const) {
    const title = { wall: "壁の種類", target: "対象者", situation: "場面" }[kind];
    const rows: string[] = [];
    for (const p of pages.filter((x) => x.kind === kind).sort((a, b) => a.name.localeCompare(b.name, "ja"))) {
      const hits = [...p.sections].flatMap(([sec, t]) => t.split("\n").filter((l) => /データに無い|データにない/.test(l) && l.trim().startsWith("- ")).map((l) => `  - ${l.trim().slice(2)}（${sec}）`));
      if (hits.length) rows.push(`- [[${p.name}]]（${hits.length}）`, ...hits);
    }
    lines.push(`## ${title}`, "", ...(rows.length ? rows : ["- なし"]), "");
  }
  write("データに無い行き先", lines);
}

// 4. 不足の台帳の写し
{
  const src = join(AGENT_DIR, "policy_requests.md");
  const body = existsSync(src) ? readFileSync(src, "utf-8").replace(/^# .*\n/, "") : "（台帳がありません）\n";
  write("不足の台帳", [...head("不足の台帳", "正本は agent/policy_requests.md です。採否はそちらに書いてください。"), body]);
}
// 5. 調べても制度が無かった行き先（制度のページと概念のページから）
{
  const lines = head("調べても制度が無かった行き先", "台帳で資料を探したが、公的な制度が見つからなかった行き先です。**本当の漏れの候補**（発見の層）。調べた範囲は agent/policy_research/ の記録にあります。");
  const byReq = new Map<string, string[]>();
  for (const p of pages) for (const [sec, t] of p.sections) for (const l of t.split("\n")) {
    if (!l.includes("調査済み・公的な制度なし")) continue;
    const reqs = [...l.matchAll(/REQ-\d+/g)].map((m) => m[0]);
    for (const r of reqs.length ? reqs : ["（REQ 不明）"]) (byReq.get(r) ?? byReq.set(r, []).get(r)!).push(`- [[${p.name}]]（${sec}）：${l.trim().replace(/^- /, "")}`);
  }
  lines.push(`${[...byReq.values()].reduce((a, b) => a + b.length, 0)}行`, "");
  for (const [r, rows] of [...byReq].sort()) lines.push(`## ${r}`, "", ...rows, "");
  write("調べても制度が無かった行き先", lines);
}

// 6. 原本の利用条件
{
  const lines = head("原本の利用条件", "原本の冒頭の「区分」（道具 agent/tools/source-license.ts が付ける）。公開するときに配布してよいのは「再配布可」だけです。");
  const pdir = join(AGENT_DIR, "policy_processed");
  const rows = new Map<string, string[]>();
  for (const f of readdirSync(pdir).filter((x) => x.endsWith(".md")).sort()) {
    const t = readFileSync(join(pdir, f), "utf-8");
    const k = t.match(/^- 区分: (.+)$/m)?.[1]?.trim() ?? "（区分なし）";
    const cond = t.match(/^- 利用条件: (.+)$/m)?.[1]?.trim() ?? "";
    (rows.get(k) ?? rows.set(k, []).get(k)!).push(`- ${f}｜${cond.slice(0, 120)}`);
  }
  for (const k of ["再配布可", "引用のみ", "不明", "（区分なし）"]) if (rows.has(k)) lines.push(`## ${k}（${rows.get(k)!.length}）`, "", ...rows.get(k)!, "");
  write("原本の利用条件", lines);
}
console.log(`一覧のページを作りました: ${dir}（壁の種類ごとの要件、要確認の制度、データに無い行き先、不足の台帳、調べても制度が無かった行き先、原本の利用条件）`);
