// クラスタの照合の集計とレポート（guide/bulk.md 4.6.9〜4.6.10）。
// results.json（数字）、report.md（エージェントが要点を書き足す下書き）、report.html（図は数字から SVG で描く）を書く。
// 声の原文は使わない（クラスタの名前・説明・判定・数だけ）。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Ctx, docShort, flagsOf, readJson, readJsonl, record } from "./bulk-lib.ts";

type Unit = { uid: string; src: string; flags: Record<string, unknown> };
type Cl = { id: string; n: number; posts: number; flags: Record<string, number> };
type DocAns = { status: string; items?: string[]; note?: string; update?: string | null };
type Rag = { id: string; label: string; summary: string; docs: Record<string, DocAns>; gap?: string | null; update?: string | null };
const ST = ["あり", "一部", "なし"] as const;

export function buildReport(ctx: Ctx, opt: { out?: string } = {}) {
  const { cfg, run } = ctx;
  const P = (...p: string[]) => join(run, ...p);
  const stats = readJson<{ sources: Record<string, { rows: number; broken: number; excluded: Record<string, number>; duplicate: number; kept: number; sample: number }>; total: number; seed: number }>(P("clean-stats.json"));
  const posts = readJson<Record<string, unknown>[]>(P("posts.json"));
  const units = readJsonl<Unit>(P("units.jsonl"));
  const clusters = readJson<Cl[]>(P("clusters.json"));
  const cand = readJson<Record<string, { direct: string[]; hyde: string[]; rhyde: string[] }>>(P("unit-cand.json"));
  const ucl = readJson<Record<string, string>>(P("unit-cluster.json"));
  const items = readJson<{ id: string; doc: string; title: string }[]>(P("policy", "items.json"));
  const title = new Map(items.map((x) => [x.id, x.title]));
  const rag: Record<string, Rag> = {};
  for (const c of clusters) { const f = P("rag", c.id + ".answer.json"); if (existsSync(f)) rag[c.id] = readJson<Rag>(f); }
  const docs = cfg.documents, flags = flagsOf(cfg), N = units.length;
  const pct = (a: number, b: number) => (b ? +((100 * a) / b).toFixed(1) : 0);
  const P1 = (a: number, b: number) => (b ? `${pct(a, b)}%` : "-");

  // ---- 集計 ----
  const status = Object.fromEntries(docs.map((d) => {
    const s: { [k: string]: number; あり: number; 一部: number; なし: number } = { あり: 0, 一部: 0, なし: 0, 未判定: 0 };
    for (const c of clusters) s[rag[c.id]?.docs?.[d.key]?.status ?? "未判定"] = (s[rag[c.id]?.docs?.[d.key]?.status ?? "未判定"] ?? 0) + c.n;
    return [d.key, s];
  }));
  const judged = clusters.filter((c) => rag[c.id]);
  const blind = judged.filter((c) => docs.every((d) => rag[c.id]!.docs?.[d.key]?.status !== "あり")).sort((a, b) => b.n - a.n);
  const allNone = judged.filter((c) => docs.every((d) => rag[c.id]!.docs?.[d.key]?.status === "なし"));
  const dan = Object.fromEntries(docs.map((d) => {
    let n = 0, s1 = 0, s2 = 0, s3 = 0;
    for (const u of units) {
      const x = rag[ucl[u.uid]!]?.docs?.[d.key];
      if (!x || x.status === "なし" || !x.items?.length) continue;
      n++;
      const ok = new Set(x.items), c = cand[u.uid]!;
      if (c.direct.some((i) => ok.has(i))) s1++;
      else if (c.hyde.some((i) => ok.has(i)) || c.rhyde.some((i) => ok.has(i))) s2++;
      else s3++;
    }
    return [d.key, { n, 段1: pct(s1, n), 段2: pct(s2, n), 段3: pct(s3, n) }];
  }));
  const skipped = posts.filter((p) => p.skip).length, target = posts.length - skipped;
  const flagPosts = Object.fromEntries(flags.map((f) => [f.key, posts.filter((p) => !p.skip && p[f.key]).length]));
  const results = {
    name: cfg.name, made: new Date().toISOString().slice(0, 10), seed: stats.seed,
    sources: stats.sources, sample: stats.total, posts: posts.length, skipped, target, units: N, flagPosts,
    items: Object.fromEntries(docs.map((d) => [d.key, items.filter((x) => x.doc === d.key).length])),
    clusters: clusters.length, judged: judged.length,
    status: Object.fromEntries(docs.map((d) => [d.key, Object.fromEntries(ST.map((s) => [s, pct(status[d.key]![s]!, N)]))])),
    blind: { clusters: blind.length, units: pct(blind.reduce((s, c) => s + c.n, 0), N), ids: blind.map((c) => c.id) },
    allNone: { clusters: allNone.length, units: pct(allNone.reduce((s, c) => s + c.n, 0), N) },
    dan,
    perCluster: clusters.map((c) => ({ id: c.id, n: c.n, label: rag[c.id]?.label ?? null, flags: c.flags, status: Object.fromEntries(docs.map((d) => [d.key, rag[c.id]?.docs?.[d.key]?.status ?? null])) })),
  };
  writeFileSync(P("results.json"), JSON.stringify(results, null, 1));

  // ---- report.md ----
  const L: string[] = [];
  L.push(`# ${cfg.name} ― 声のクラスタと文書の照合`, "");
  L.push("> 下書きです。1節の要点は、数字を確かめてから書き足します（skill の vpg-report）。声の原文は載せていません（クラスタの名前と説明は、言い換えた困りごとから作ったもの）。", "");
  L.push(`作成：${results.made}　照らした文書：${docs.map((d) => d.name).join("、")}`, "");
  L.push("## 1. 要点", "", "（ここに要点を書く）", "");
  L.push("## 2. データと手順", "");
  L.push("| 段 | 内容 | 件数 |", "|---|---|---|");
  for (const [name, s] of Object.entries(stats.sources)) {
    const ex = Object.entries(s.excluded).map(([k, v]) => `${k} ${v.toLocaleString()}`).join("、");
    L.push(`| 元データ（${name}） | 声の数 | ${s.rows.toLocaleString()} |`);
    L.push(`| クレンジング（${name}） | 壊れた行 ${s.broken.toLocaleString()}${ex ? "、" + ex : ""}、完全な重複 ${s.duplicate.toLocaleString()} を除く | ${s.kept.toLocaleString()} |`);
    L.push(`| 標本（${name}） | ${s.sample === s.kept ? "全件" : "層別、乱数の種は固定"} | ${s.sample.toLocaleString()} |`);
  }
  L.push(`| 抽出（LLM） | 困りごとが読み取れない声を除き、困りごとを1〜3個取り出して言い換える | 声 ${target.toLocaleString()} → 困りごと ${N.toLocaleString()} |`);
  L.push(`| クラスタ（手元） | 困りごとを手元の埋め込みで k-means（k=${clusters.length}）に分ける | ${clusters.length} クラスタ |`);
  L.push(`| 照合（手元） | 困りごとごとに、文書の項目（${items.length}項目）を3つの道で探す：素の検索／HyDE／逆HyDE | 上位${cfg.cluster?.top ?? 5}件 |`);
  L.push(`| Agentic RAG（LLM） | クラスタごとに、エージェントが文書を自分で検索・精読し、「あり／一部／なし」と盲点を判定 | ${judged.length} クラスタ |`, "");
  if (flags.length) L.push(`対象の声 ${target.toLocaleString()} 件のうち、${flags.map((f) => `「${f.label}」は ${flagPosts[f.key]!.toLocaleString()} 件（${P1(flagPosts[f.key]!, target)}）`).join("、")}でした（LLM の読み取り）。`, "");
  L.push("[[図:処理の流れ]]", "");
  L.push("## 3. 文書ごとの「届き方」", "", "困りごとの数で重みを付けた割合です（クラスタの判定を、クラスタに属する困りごとに当てはめた）。", "");
  L.push("| 文書 | あり | 一部 | なし |", "|---|---|---|---|");
  for (const d of docs) L.push(`| ${d.name} | ${P1(status[d.key]!.あり, N)} | ${P1(status[d.key]!.一部, N)} | ${P1(status[d.key]!.なし, N)} |`);
  L.push("", "[[図:届き方]]", "");
  L.push(`どの文書にも「あり」が無いクラスタ：${blind.length} クラスタ（困りごとの ${results.blind.units}%）。うち、どの文書も「なし」：${allNone.length} クラスタ（${results.allNone.units}%）。`, "");
  L.push("### 言語的なズレ（検索で届くか）", "");
  L.push("エージェントが「あり／一部」の根拠に選んだ項目が、困りごとの検索の上位に入ったかを数えました。素の検索で届けば「段1」、HyDE か逆HyDE でだけ届けば「段2」（言い換えで埋まるズレ）、どちらでも届かずエージェントの探索でだけ見つかれば「段3」です。", "");
  L.push("| 文書 | 対象の困りごと | 段1 素の検索で届く | 段2 HyDE・逆HyDE で届く | 段3 探索でだけ見つかる |", "|---|---|---|---|---|");
  for (const d of docs) L.push(`| ${d.name} | ${dan[d.key]!.n.toLocaleString()} | ${dan[d.key]!.段1}% | ${dan[d.key]!.段2}% | ${dan[d.key]!.段3}% |`);
  L.push("", "[[図:段]]", "");
  const fl = (c: Cl) => flags.map((f) => `、${f.label} ${(c.flags[f.key]! * 100).toFixed(0)}%`).join("");
  L.push("## 4. 盲点の候補（内容的なズレ）", "", "どの文書にも「あり」が無いクラスタを、大きい順に並べました。", "");
  for (const c of blind) {
    const r = rag[c.id]!;
    L.push(`### ${c.id} ${r.label}（困りごと ${c.n}件${fl(c)}）`, "", `- 説明：${r.summary}`);
    for (const d of docs) { const x = r.docs?.[d.key]; if (x) L.push(`- ${d.name}：**${x.status}**${x.items?.length ? "（" + x.items.map((i) => `${i} ${title.get(i) ?? ""}`).join("、") + "）" : ""}　${x.note ?? ""}`); }
    if (r.gap) L.push(`- 盲点：${r.gap}`);
    if (r.update) L.push(`- 更新の案：${r.update}`);
    L.push("");
  }
  L.push("## 5. 文書ごとの更新の案", "", "「あり」でないクラスタについて、エージェントが書いた案です（大きいクラスタの順）。", "");
  for (const d of docs) {
    L.push(`### ${d.name}`, "");
    const rows = judged.filter((c) => rag[c.id]!.docs?.[d.key]?.status !== "あり")
      .map((c) => ({ c, u: rag[c.id]!.docs?.[d.key]?.update ?? (rag[c.id]!.update && rag[c.id]!.update!.includes(docShort(d)) ? rag[c.id]!.update : null) }))
      .filter((x) => x.u).sort((a, b) => b.c.n - a.c.n);
    for (const { c, u } of rows) L.push(`- ${c.id} ${rag[c.id]!.label}（${c.n}件）：${u}`);
    if (!rows.length) L.push("- （該当なし）");
    L.push("");
  }
  L.push("## 6. 全部のクラスタ", "");
  L.push(`| クラスタ | 名前 | 困りごと | ${flags.map((f) => f.label).join(" | ")}${flags.length ? " | " : ""}${docs.map((d) => docShort(d)).join(" | ")} |`, `|${"---|".repeat(3 + flags.length + docs.length)}`);
  for (const c of clusters) L.push(`| ${c.id} | ${rag[c.id]?.label ?? "（未判定）"} | ${c.n} | ${flags.map((f) => `${(c.flags[f.key]! * 100).toFixed(0)}%`).join(" | ")}${flags.length ? " | " : ""}${docs.map((d) => rag[c.id]?.docs?.[d.key]?.status ?? "-").join(" | ")} |`);
  L.push("");
  if (flags.length >= 2) L.push("[[図:クラスタの位置]]", "");
  L.push("## 7. この結果の限界", "");
  L.push("- **標本**：1人あたりの件数に上限を付けたときは、数字は声の数ではなく「書き手の広がり」に近い。小さいクラスタ（数十件）は、ぶれが大きい");
  L.push("- **声の場の性質**：どんな場で、誰が、何のために書いた声かで、制度に届くべき声の割合は変わる");
  L.push("- **LLM の判定**：抽出・旗・クラスタの名前・判定は LLM による。強いモデルとの一致（κ）と、人の抜き取りの確かめを添える");
  L.push("- **クラスタの判定を困りごとに当てはめている**：クラスタの中には、判定と合わない困りごとも混ざる");
  L.push("- **照らした文書の範囲**：項目にした章と、PDF から取った文字の取りこぼし");
  L.push("- **再現性**：クレンジング・標本・埋め込み・クラスタ・検索は、種を固定した手元の計算で、同じ入力から同じ結果が出る。LLM の段は同じ答えが出るとは限らない（答えのファイルを残してある）");
  L.push("");
  const md = L.join("\n");
  // 要点を書き足した report.md は上書きしない（下書きは report-draft.md に書く）
  let outMd = opt.out ?? P("report.md");
  if (!opt.out && existsSync(outMd) && !readFileSync(outMd, "utf8").includes("（ここに要点を書く）")) {
    outMd = P("report-draft.md");
    console.log("report.md は書き足し済みなので上書きしません。新しい下書きは report-draft.md。HTML は report html で md から作り直す");
  }
  writeFileSync(outMd, md);
  const outHtml = outMd.replace(/\.md$/, ".html");
  writeFileSync(outHtml, mdToHtml(md, figures(results, cfg.documents, flags)));
  record(ctx, "report", { clusters: clusters.length, judged: judged.length, blind: blind.length });
  console.log(`書きました：${outMd}、${outHtml}、${P("results.json")}（判定のあるクラスタ ${judged.length}/${clusters.length}、盲点の候補 ${blind.length}）`);
  if (judged.length < clusters.length) console.log("判定の無いクラスタがあります（rag check）");
}

/** 書き足した md から、図ごと HTML を作り直す（図の数字は results.json から） */
export function htmlFromMd(ctx: Ctx, mdFile: string) {
  const r = readJson<Res>(join(ctx.run, "results.json"));
  const out = mdFile.replace(/\.md$/, "") + ".html";
  const html = mdToHtml(readFileSync(mdFile, "utf8"), figures(r, ctx.cfg.documents, flagsOf(ctx.cfg)));
  writeFileSync(out, html);
  const leak = ["${", "undefined", "NaN"].filter((x) => html.includes(x));
  console.log(`書きました：${out}${leak.length ? "　置き換え漏れの疑い：" + leak.join("、") : ""}`);
}

// ======================= 図（数字から SVG） =======================
const esc = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const C_ST = ["#1f5f8b", "#c5ccd3", "#c0612b"], I_ST = ["#fff", "#1f2933", "#fff"];
const C_DAN = ["#c3d6ea", "#5b8fc0", "#1f4e79"], I_DAN = ["#1f2933", "#fff", "#fff"];
let figNo = 0;
function stackChart(o: { id: string; title: string; note?: string; rows: { label: string; vals: number[] }[]; keys: string[]; colors: string[]; inks: string[] }) {
  const W = 920, L = 220, R = 16, bw = W - L - R, bh = 34, gap = 22, top = 8, H = top + o.rows.length * (bh + gap);
  let g = "";
  o.rows.forEach((r, i) => {
    const y = top + i * (bh + gap);
    g += `<text x="${L - 12}" y="${y + bh / 2 + 5}" text-anchor="end" class="rl">${esc(r.label.length > 14 ? r.label.slice(0, 14) + "…" : r.label)}</text>`;
    let x = L;
    o.keys.forEach((k, j) => {
      const v = r.vals[j]!, w = (bw * v) / 100;
      if (!(w > 0)) return;
      const ww = Math.max(w - 2, 1);
      g += `<rect x="${x}" y="${y}" width="${ww}" height="${bh}" rx="3" fill="${o.colors[j]}"><title>${esc(r.label)}：${esc(k)} ${v}%</title></rect>`;
      if (ww >= 46) g += `<text x="${x + ww / 2}" y="${y + bh / 2 + 5}" text-anchor="middle" class="sv" fill="${o.inks[j]}">${Math.round(v)}%</text>`;
      x += w;
    });
  });
  let ax = ""; for (const t of [0, 50, 100]) ax += `<text x="${L + (bw * t) / 100}" y="${H + 6}" text-anchor="${t === 0 ? "start" : t === 100 ? "end" : "middle"}" class="ax">${t}%</text>`;
  const legend = o.keys.map((k, j) => `<span class="lg"><i style="background:${o.colors[j]}"></i>${esc(k)}</span>`).join("");
  return `<figure class="chart" id="${o.id}"><figcaption class="ft">図${++figNo}　${esc(o.title)}</figcaption><div class="legend">${legend}</div><svg viewBox="0 0 ${W} ${H + 12}" role="img" aria-label="${esc(o.title)}">${g}${ax}</svg>${o.note ? `<p class="fn">${esc(o.note)}</p>` : ""}</figure>`;
}
type Res = { status: Record<string, Record<string, number>>; dan: Record<string, { 段1: number; 段2: number; 段3: number }>; sample: number; units: number; clusters: number; target: number; sources: Record<string, { rows: number }>; items: Record<string, number>; perCluster: { id: string; n: number; label: string | null; flags: Record<string, number>; status: Record<string, string | null> }[] };
function figures(r: Res, docs: Ctx["cfg"]["documents"], flags: ReturnType<typeof flagsOf>): Record<string, () => string> {
  figNo = 0;
  return {
    処理の流れ: () => {
      const raw = Object.values(r.sources).reduce((s, x) => s + x.rows, 0), nItems = Object.values(r.items).reduce((s, x) => s + x, 0);
      const steps: [string[], number, string][] = [
        [["クレンジング"], 0, `${raw.toLocaleString()}件`], [["標本"], 0, `${r.sample.toLocaleString()}件`], [["困りごとの", "取り出し"], 1, `${r.units.toLocaleString()}件`],
        [["埋め込みと", "クラスタ"], 0, `${r.clusters}クラスタ`], [["3つの道で", "照合"], 0, `${nItems}項目`], [["Agentic", "RAG"], 1, `${r.clusters}クラスタ×${docs.length}文書`], [["集計"], 0, "表・図"],
      ];
      const fill = ["#eef3f8", "#fbeadf"], stroke = ["#7f9fbd", "#c0612b"], tag = ["手元", "LLM"];
      const bw = 116, gap = 14, x0 = 6, by = 8, bh = 132, W = x0 * 2 + steps.length * bw + (steps.length - 1) * gap, cx = (k: number) => x0 + k * (bw + gap);
      let g = "";
      steps.forEach(([nm, t, n], k) => {
        const x = cx(k);
        g += `<rect x="${x}" y="${by}" width="${bw}" height="${bh}" rx="8" fill="${fill[t]}" stroke="${stroke[t]}" stroke-width="1.5"/><text x="${x + bw / 2}" y="${by + 26}" text-anchor="middle" class="fno">${k + 1}</text>`;
        nm.forEach((s, j) => (g += `<text x="${x + bw / 2}" y="${by + 54 + j * 20}" text-anchor="middle" class="fnm">${esc(s)}</text>`));
        g += `<text x="${x + bw / 2}" y="${by + 102}" text-anchor="middle" class="ftg" fill="${stroke[t]}">${tag[t]}</text><text x="${x + bw / 2}" y="${by + 122}" text-anchor="middle" class="fct">${esc(n)}</text>`;
        if (k < steps.length - 1) g += `<path d="M${x + bw + 3} ${by + bh / 2 - 5} l6 5 l-6 5" fill="none" stroke="#7b8794" stroke-width="1.8"/>`;
      });
      const br = (a: number, b: number, l: string) => { const x1 = cx(a) + 4, x2 = cx(b) + bw - 4, y = by + bh + 14; return `<path d="M${x1} ${y} v8 H${x2} v-8" fill="none" stroke="#9aa5b1" stroke-width="1.5"/><text x="${(x1 + x2) / 2}" y="${y + 30}" text-anchor="middle" class="fbr">${esc(l)}</text>`; };
      g += br(0, 3, "広聴AI・TTTC と同じ流れ") + br(4, 5, "クラスタを文書に照らす段");
      const legend = `<span class="lg"><i style="background:${fill[0]};border:1.5px solid ${stroke[0]}"></i>手元の計算（外に出さない）</span><span class="lg"><i style="background:${fill[1]};border:1.5px solid ${stroke[1]}"></i>LLM を使う段</span>`;
      return `<figure class="chart" id="fig-flow"><figcaption class="ft">図${++figNo}　処理の流れ</figcaption><div class="legend">${legend}</div><svg viewBox="0 0 ${W} ${by + bh + 56}" role="img" aria-label="処理の流れ">${g}</svg></figure>`;
    },
    届き方: () => stackChart({ id: "fig-status", title: "文書ごとの判定（困りごとの数で重み付け）", rows: docs.map((d) => ({ label: docShort(d), vals: ["あり", "一部", "なし"].map((s) => r.status[d.key]![s]!) })), keys: ["あり（直接応える）", "一部（触れるが当てはめにくい）", "なし"], colors: C_ST, inks: I_ST, note: "小さい値の数字は上の表を参照。" }),
    段: () => stackChart({ id: "fig-dan", title: "困りごとの言葉で探して、文書の該当箇所に届くか", rows: docs.map((d) => ({ label: docShort(d), vals: [r.dan[d.key]!.段1, r.dan[d.key]!.段2, r.dan[d.key]!.段3] })), keys: ["段1 素の検索で届く", "段2 言い換え（HyDE・逆HyDE）で届く", "段3 エージェントの探索でだけ見つかる"], colors: C_DAN, inks: I_DAN, note: "3つの段の合計が100%。濃いほど、本人の言葉からは見つけにくい。" }),
    クラスタの位置: () => {
      const fx = flags[0]!, fy = flags[1]!;
      const pts = r.perCluster.map((c) => ({ ...c, x: c.flags[fx.key]! * 100, y: c.flags[fy.key]! * 100, blind: !docs.some((d) => c.status[d.key]! === "あり") }));
      const W = 920, L = 56, R = 20, T = 12, B = 46, pw = W - L - R, ph = 400, H = T + ph + B;
      const xmax = Math.max(20, Math.ceil(Math.max(...pts.map((p) => p.x)) / 10) * 10), ymax = Math.max(20, Math.ceil(Math.max(...pts.map((p) => p.y)) / 10) * 10);
      const sx = (v: number) => L + (pw * v) / xmax, sy = (v: number) => T + ph - (ph * v) / ymax;
      const nmax = Math.max(...pts.map((p) => p.n)), rad = (n: number) => 4 + 8 * Math.sqrt(n / nmax);
      let g = "";
      for (let v = 0; v <= xmax; v += xmax / 4) g += `<line x1="${sx(v)}" y1="${T}" x2="${sx(v)}" y2="${T + ph}" class="gr"/><text x="${sx(v)}" y="${T + ph + 18}" text-anchor="middle" class="ax">${Math.round(v)}%</text>`;
      for (let v = 0; v <= ymax; v += ymax / 4) g += `<line x1="${L}" y1="${sy(v)}" x2="${L + pw}" y2="${sy(v)}" class="gr"/><text x="${L - 8}" y="${sy(v) + 4}" text-anchor="end" class="ax">${Math.round(v)}%</text>`;
      g += `<text x="${L + pw / 2}" y="${H - 6}" text-anchor="middle" class="axt">${esc(fx.label)}の割合 →</text><text transform="translate(14 ${T + ph / 2}) rotate(-90)" text-anchor="middle" class="axt">${esc(fy.label)}の割合 →</text>`;
      for (const p of [...pts].sort((a, b) => b.n - a.n)) g += `<circle cx="${sx(p.x)}" cy="${sy(p.y)}" r="${rad(p.n)}" fill="${p.blind ? "#c0612b" : "#1f5f8b"}" fill-opacity="0.78" stroke="#fff" stroke-width="1.5"><title>${esc(p.id)} ${esc(p.label ?? "")}：困りごと ${p.n}件、${esc(fx.label)} ${p.x.toFixed(0)}%、${esc(fy.label)} ${p.y.toFixed(0)}%${p.blind ? "（盲点の候補）" : ""}</title></circle>`;
      const legend = `<span class="lg"><i style="background:#c0612b;border-radius:50%"></i>盲点の候補（どの文書にも「あり」が無いクラスタ）</span><span class="lg"><i style="background:#1f5f8b;border-radius:50%"></i>どれかの文書に「あり」があるクラスタ</span><span class="lg">円の大きさ＝困りごとの数</span>`;
      return `<figure class="chart" id="fig-scatter"><figcaption class="ft">図${++figNo}　クラスタの位置：${esc(fx.label)}と${esc(fy.label)}</figcaption><div class="legend">${legend}</div><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="クラスタの散布図">${g}</svg><p class="fn">点に重ねると、クラスタの名前と数字が出る。</p></figure>`;
    },
  };
}

// ======================= Markdown → HTML =======================
/** 見出し・段落・引用・表・入れ子の箇条書き・太字・コードに対応。[[図:名前]] の行に図を置く。4節のクラスタと6節の長い表は折りたたむ */
export function mdToHtml(md: string, figs: Record<string, () => string> = {}) {
  const ST: Record<string, string> = { あり: "a", 一部: "p", なし: "n" };
  const badge = (v: string) => `<span class="st st-${ST[v]}">${v}</span>`;
  const inline = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/<strong>(あり|一部|なし)<\/strong>/g, (_m, v) => badge(v));
  const lines = md.replace(/\r/g, "").split("\n"), html: string[] = [], toc: [string, string][] = [];
  let i = 0, inDetails = false, section = "", introDone = false;
  const closeDetails = () => { if (inDetails) { html.push("</div></details>"); inDetails = false; } };
  while (i < lines.length) {
    const l = lines[i]!;
    let m: RegExpMatchArray | null;
    if (!l.trim()) { i++; continue; }
    if ((m = l.match(/^\[\[図:(.+)\]\]$/))) { html.push(figs[m[1]!]?.() ?? ""); i++; continue; }
    if ((m = l.match(/^(#{1,3}) (.*)$/))) {
      const lv = m[1]!.length;
      if (lv === 1) html.push(`<h1>${inline(m[2]!)}</h1>`);
      else if (lv === 2) {
        closeDetails();
        if (!introDone) { introDone = true; html.push("<!--TOC-->"); }
        section = (m[2]!.match(/^(\d+)\./) ?? [])[1] ?? "";
        const id = `s${section || toc.length + 1}`;
        toc.push([id, m[2]!]);
        html.push(`<h2 id="${id}">${inline(m[2]!)}</h2>`);
      } else if (section === "4" && /^c\d+/.test(m[2]!)) { closeDetails(); html.push(`<details class="item"><summary>${inline(m[2]!)}</summary><div class="body">`); inDetails = true; }
      else { closeDetails(); html.push(`<h3>${inline(m[2]!)}</h3>`); }
      i++; continue;
    }
    if (l.startsWith(">")) { const b: string[] = []; while (i < lines.length && lines[i]!.startsWith(">")) b.push(lines[i++]!.replace(/^>\s?/, "")); html.push(`<div class="note">${inline(b.join(" "))}</div>`); continue; }
    if (l.startsWith("|")) {
      const rows: string[] = []; while (i < lines.length && lines[i]!.startsWith("|")) rows.push(lines[i++]!);
      const cells = (r: string) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(rows[0]!), body = rows.slice(2).map(cells);
      const t = `<div class="tw"><table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td${/^[\d.,%\s-]+$/.test(c) ? ' class="n"' : ST[c] ? ' class="c"' : ""}>${ST[c] ? badge(c) : inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      html.push(section === "6" && body.length > 20 ? `<details class="item"><summary>${body.length} クラスタの表を開く</summary><div class="body">${t}</div></details>` : t);
      continue;
    }
    if (/^\s*(-|\d+\.) /.test(l)) {
      const items: string[] = [];
      while (i < lines.length && (/^\s*(-|\d+\.) /.test(lines[i]!) || /^\s{2,}\S/.test(lines[i]!))) items.push(lines[i++]!);
      const o: string[] = [], stack: string[] = [];
      for (const it of items) {
        const mm = it.match(/^(\s*)(-|\d+\.) (.*)$/);
        if (!mm) { o.push(" " + inline(it.trim())); continue; }
        const d = Math.floor(mm[1]!.length / 2), tag = mm[2]! === "-" ? "ul" : "ol";
        while (stack.length > d + 1) o.push(`</li></${stack.pop()}>`);
        if (stack.length === d + 1 && stack[d] !== tag) o.push(`</li></${stack.pop()}>`);
        if (stack.length < d + 1) { o.push(`<${tag}>`); stack.push(tag); } else o.push("</li>");
        o.push(`<li>${inline(mm[3]!).replace(/^([^：<]{2,40})：(<span class="st)/, "<b>$1</b>：$2")}`);
      }
      while (stack.length) o.push(`</li></${stack.pop()}>`);
      html.push(o.join(""));
      continue;
    }
    const p: string[] = []; while (i < lines.length && lines[i]!.trim() && !/^(#|>|\||\[\[図:|\s*(-|\d+\.) )/.test(lines[i]!)) p.push(lines[i++]!);
    html.push(`<p${introDone ? "" : ' class="meta"'}>${inline(p.join(""))}</p>`);
  }
  closeDetails();
  const tocHtml = `<nav class="toc"><div class="tt">目次</div><ol>${toc.map(([id, t]) => `<li><a href="#${id}">${esc(t.replace(/^\d+\.\s*/, ""))}</a></li>`).join("")}</ol></nav>`;
  const title = (md.match(/^# (.*)$/m) ?? [])[1] ?? "レポート";
  return `<!doctype html>\n<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>\n${html.join("\n").replace("<!--TOC-->", tocHtml)}\n</main><script>addEventListener("beforeprint",()=>document.querySelectorAll("details").forEach(d=>d.open=true))</script></body></html>\n`;
}
const CSS = `
:root{--ink:#1f2933;--sub:#52606d;--line:#d9e2ec;--bg:#f7f9fb;--card:#fff;--accent:#1f4e79;--a:#1f5f8b;--p:#c5ccd3;--n:#c0612b}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.85 "Hiragino Sans","Yu Gothic UI","Meiryo",sans-serif}
main{max-width:920px;margin:0 auto;padding:48px 28px 96px}
h1{font-size:27px;line-height:1.45;margin:0 0 18px;color:var(--accent)}
h2{font-size:21px;margin:56px 0 14px;padding-bottom:6px;border-bottom:2px solid var(--accent)}
h3{font-size:17px;margin:28px 0 8px}p{margin:10px 0}p.meta{color:var(--sub);font-size:14px}
.note{margin:16px 0;padding:12px 16px;background:#fff7e6;border-left:4px solid #b7791f;color:#5c4410;font-size:15px}
ul,ol{margin:8px 0;padding-left:1.6em}li{margin:4px 0}
.toc{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 20px;margin:24px 0}.toc .tt{font-weight:600;color:var(--sub);font-size:14px}.toc ol{margin:4px 0;columns:2;column-gap:32px}.toc a{color:var(--accent);text-decoration:none}
.tw{overflow-x:auto;margin:14px 0}table{border-collapse:collapse;width:100%;background:var(--card);font-size:14.5px}
th,td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}th{background:#eef2f7;font-weight:600}td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}td.c{text-align:center;white-space:nowrap}
.st{display:inline-block;padding:0 9px;border-radius:10px;font-size:13px;font-weight:600;line-height:1.7}.st-a{background:var(--a);color:#fff}.st-p{background:var(--p);color:var(--ink)}.st-n{background:var(--n);color:#fff}
details.item{background:var(--card);border:1px solid var(--line);border-radius:8px;margin:8px 0}details.item>summary{cursor:pointer;font-weight:600;padding:10px 16px}details.item[open]>summary{border-bottom:1px solid var(--line)}details.item>.body{padding:4px 18px 12px}
figure.chart{margin:20px 0 26px;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:16px 18px 12px}.ft{font-weight:700;font-size:16px;margin-bottom:6px}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13.5px;margin-bottom:10px}.lg{display:inline-flex;align-items:center;gap:6px}.lg i{display:inline-block;width:14px;height:14px;border-radius:3px}
figure.chart svg{width:100%;height:auto;display:block}
svg .rl{font-size:15px;fill:var(--ink)}svg .gr{stroke:#e4e9ef;stroke-width:1}svg .axt{font-size:13px;fill:var(--sub)}svg .ax{font-size:12px;fill:var(--sub)}svg .sv{font-size:14px;font-weight:700}
svg .fno{font-size:13px;fill:var(--sub);font-weight:700}svg .fnm{font-size:15.5px;font-weight:700;fill:var(--ink)}svg .ftg{font-size:13px;font-weight:700}svg .fct{font-size:12.5px;fill:var(--sub)}svg .fbr{font-size:13.5px;fill:var(--sub)}
.fn{font-size:13.5px;color:var(--sub);margin:8px 0 0}code{font-size:13px;background:#eef2f7;padding:1px 5px;border-radius:4px}
@media (max-width:640px){main{padding:28px 16px 64px}.toc ol{columns:1}}
@media print{body{background:#fff}main{max-width:none;padding:0}details.item>.body{display:block!important}figure.chart{break-inside:avoid}.toc{display:none}}
`;
// 単独でも使える：npx tsx agent/tools/bulk-report.ts --html <入力.md> <出力.html>（図の置き場の無い Markdown を HTML にする）
if (process.argv[1]?.endsWith("bulk-report.ts") && process.argv[2] === "--html") {
  writeFileSync(process.argv[4]!, mdToHtml(readFileSync(process.argv[3]!, "utf8")));
  console.log("書きました", process.argv[4]);
}
