// 揺れの幅：同じ（か、一部だけ違う）設定で回した実行どうしを比べる。報告では、一つの困りごとの判定ではなく、集計とこの幅で示す。
// 比べるもの：
//   入力が同じか      困りごとの文、HyDE（run.json の fixed）、候補の並び
//   一つひとつの揺れ  区分が変わった割合、「合う」の組の一致（Jaccard）、yes の組の一致
//   集計の揺れ        区分ごとの件数（実行ごと）。--gold を付けると、正解に対する届く割合・選ぶ割合も
// usage: npx tsx scripts/stability.ts <実行 A> <実行 B> [<実行 C> ...] [--gold "data/local/funnel/<名前>/gold-*.json"] [--k 3]
import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { VoiceResult } from "../src/types.ts";
import { readJson } from "../src/util.ts";
import { loadGold } from "./lib/gold.ts";

const { values: o, positionals: runs } = parseArgs({ allowPositionals: true, options: { gold: { type: "string" }, k: { type: "string", default: "3" } } });
if (runs.length < 2) throw new Error("usage: stability.ts <run A> <run B> [...] [--gold glob] [--k 3]");
const K = Number(o.k);
type Run = { dir: string; rs: Map<string, VoiceResult>; rec: { fixed?: { units?: { sha256: string }; hyde?: { sha256: string } }; config?: { prompts?: Record<string, { version: string }> }; llm?: { costUsd: number | null } } };
const load = (dir: string): Run => ({ dir, rs: new Map(readJson<VoiceResult[]>(join(dir, "results.json")).map((r) => [r.id, r])), rec: readJson(join(dir, "run.json")) });
const R = runs.map(load);
const FIT = (c: string) => c === "yes" || c === "partial";
const setOf = (r: VoiceResult, f: (c: string) => boolean) => new Set(r.judgments.filter((j) => f(j.content_fit)).map((j) => j.id));
const jac = (pairs: [Set<string>, Set<string>][]) => { let i = 0, u = 0; for (const [a, b] of pairs) { for (const x of a) if (b.has(x)) i++; u += new Set([...a, ...b]).size; } return u ? i / u : 1; };
const pc = (x: number) => `${(x * 100).toFixed(1)}%`;

console.log("■ 実行");
for (const r of R) console.log(`  ${r.dir}｜困りごと ${r.rs.size}｜判定 ${r.rec.config?.prompts?.judge?.version ?? "?"}${r.rec.config?.prompts?.judgeDirect ? `（直の判定 ${r.rec.config.prompts.judgeDirect.version}。エージェントの設定はこちら）` : ""}｜固定 units ${r.rec.fixed?.units?.sha256 ?? "なし"}・HyDE ${r.rec.fixed?.hyde?.sha256 ?? "なし"}｜費用 ${r.rec.llm?.costUsd?.toFixed(2) ?? "?"} USD`);

console.log("\n■ 一つひとつの揺れ（2つずつ）");
for (let a = 0; a < R.length; a++) for (let b = a + 1; b < R.length; b++) {
  const A = R[a]!, B = R[b]!;
  const ids = [...A.rs.keys()].filter((i) => B.rs.has(i));
  const sameText = ids.filter((i) => A.rs.get(i)!.unit?.text === B.rs.get(i)!.unit?.text).length;
  const sameHyde = ids.filter((i) => JSON.stringify(A.rs.get(i)!.hyde ?? null) === JSON.stringify(B.rs.get(i)!.hyde ?? null)).length;
  const sameCand = ids.filter((i) => A.rs.get(i)!.candidates.map((c) => c.pid).join() === B.rs.get(i)!.candidates.map((c) => c.pid).join()).length;
  const churn = ids.filter((i) => A.rs.get(i)!.category !== B.rs.get(i)!.category).length / ids.length;
  const j1 = jac(ids.map((i) => [setOf(A.rs.get(i)!, FIT), setOf(B.rs.get(i)!, FIT)]));
  const j2 = jac(ids.map((i) => [setOf(A.rs.get(i)!, (c) => c === "yes"), setOf(B.rs.get(i)!, (c) => c === "yes")]));
  console.log(`  ${basename(A.dir)} ↔ ${basename(B.dir)}（共通 ${ids.length}）`);
  console.log(`    入力が同じ：文 ${sameText}、HyDE ${sameHyde}、候補の並び ${sameCand}`);
  console.log(`    区分が変わった ${pc(churn)}、合うの組の一致 ${pc(j1)}、yes の組の一致 ${pc(j2)}`);
  if (sameText < ids.length) console.log("    注意：困りごとの文が違う。分割の揺れが混ざっている（freeze-units.ts と --units でそろえる）");
  else if (sameHyde < ids.length * 0.99) console.log("    注意：HyDE が違う。HyDE の揺れが混ざっている（freeze-hyde.ts と --hyde でそろえる）");
}

console.log("\n■ 区分ごとの件数（実行ごと）");
const cats = [...new Set(R.flatMap((r) => [...r.rs.values()].map((x) => x.category)))].sort();
for (const c of cats) console.log(`  ${c}：${R.map((r) => [...r.rs.values()].filter((x) => x.category === c).length).join(" / ")}`);

if (o.gold) {
  const { files, gold } = loadGold(o.gold);
  console.log(`\n■ 正解（${files.length}ファイル、${gold.size}件）に対して（上位 ${K}件）`);
  for (const r of R) {
    const ids = [...gold.keys()].filter((i) => r.rs.has(i) && gold.get(i)!.policy_relevant);
    const G = (i: string) => new Set(gold.get(i)!.fits.filter((f) => FIT(f.content_fit)).map((f) => f.program));
    const withG = ids.filter((i) => G(i).size);
    const reach = withG.filter((i) => r.rs.get(i)!.candidates.slice(0, K).some((c) => G(i).has(c.pid))).length / withG.length;
    const sel = withG.filter((i) => [...setOf(r.rs.get(i)!, FIT)].some((p) => G(i).has(p))).length / withG.length;
    let tp = 0, fp = 0, fn = 0;
    for (const i of ids) { const S = setOf(r.rs.get(i)!, FIT), g2 = G(i); for (const p of S) g2.has(p) ? tp++ : fp++; for (const p of g2) if (!S.has(p)) fn++; }
    console.log(`  ${basename(r.dir)}：届く（橋の上位 ${K}件）${pc(reach)}、選ぶ ${pc(sel)}、組の適合率 ${pc(tp / (tp + fp))}、再現率 ${pc(tp / (tp + fn))}`);
  }
}
