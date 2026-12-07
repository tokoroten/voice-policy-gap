// 静的レポート（design.md 7.3）：分析の結果から1枚の HTML を組み立てる。LLM は使わない。
// - 数字はすべて summarize()（aggregate.ts）から出す。ページを見た人が、結果のファイルと突き合わせて確かめられる
// - 声の原文は載せない。分割で取り出した文（unit.text / context）、引用（awareness_quote など）、HyDE の文は入れない
//   載せるのは判定が書いた言い換え（needs、unmet_need、reason）だけ。aggregateOnly ならそれも載せない
// - 並べ替え・絞り込みはページの中の JavaScript で行う。外部のファイルやサーバーは使わない
import { summarize, type Summary } from "./aggregate.ts";
import type { ProgramIndex } from "./programIndex.ts";
import type { RunRecord } from "./runRecord.ts";
import { CATEGORIES, type Category, type VoiceResult } from "./types.ts";

export interface ReportOptions {
  /** 判定の言い換え（needs・理由・① の困りごと）も載せない。集計だけにする */
  aggregateOnly?: boolean;
  /** ページの上に出す注意（試運転、見本の未検証のページの数など） */
  banner?: string;
  judgeTopK?: number;
  /** 集計だけのレポートで、件数がこれ未満の行（制度、要件、決め手の事実）を伏せる。既定 3 */
  minCount?: number;
  /** 集計だけの版の題名に使う名前（実行の名前など。声のファイルの名前は使わない） */
  title?: string;
}

const DESCRIPTIONS: Record<Category, string> = {
  "該当": "内容が合う制度があり、要件も満たすと言える",
  "③": "制度があり対象にも入ると言えるが、本人が知らない・どこに聞けばよいか分からない",
  "該当（要件不明）": "内容が合う制度はあるが、要件を満たすかを決める事実が書かれていない",
  "一部該当": "一部だけ合う制度がある",
  "②": "内容が合う制度はあるが、要件で外れる",
  "①（話を聞く窓口のみ）": "中身のある制度がなく、話を聞く窓口だけがある",
  "①": "内容が合う制度が見つからない",
  "対象外（私的な悩み）": "制度の対象になる困りごとではない（私的な悩み）",
  "判定不能": "LLM が回答を拒否した、または情報が足りない。漏れとは数えない",
};

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const n = (x: number) => x.toLocaleString("ja-JP");
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "–");

/** ページに埋め込む、困りごとごとの行（声の原文を含めない） */
interface Row {
  id: string;
  voiceId: string;
  topic: string;
  category: Category;
  unaware: boolean;
  needs: string;
  unmet: string;
  judgments: { program: string; fit: string; eligibility: string; failed: string[]; deciding: string[]; reason: string }[];
}

function rows(results: VoiceResult[], ix: ProgramIndex, aggregateOnly: boolean): Row[] {
  return results.map((r) => ({
    id: r.id,
    voiceId: r.voiceId ?? r.id,
    topic: r.topic ?? "",
    category: r.category,
    unaware: !!r.unaware,
    needs: aggregateOnly ? "" : r.needs ?? "",
    unmet: aggregateOnly ? "" : r.unmet_need ?? "",
    judgments: r.judgments
      .filter((j) => j.content_fit === "yes" || j.content_fit === "partial")
      .map((j) => ({
        program: ix.byId.get(j.id)?.name ?? j.id,
        fit: j.content_fit,
        eligibility: j.eligibility,
        failed: j.failed_requirements,
        deciding: j.deciding ?? [],
        reason: aggregateOnly ? "" : j.reason,
      })),
  }));
}

function runSection(run: Partial<RunRecord> | undefined, hideName = false): string {
  if (!run) return "<p>実行の記録（run.json）がありません。</p>";
  const kv: [string, unknown][] = [
    ["作成", run.createdAt],
    ["ツール", run.tool ? `${run.tool.name} ${run.tool.version}（Node ${run.tool.node}）` : "（記録なし）"],
    ["声のデータ", run.voices ? `${hideName ? "（ファイルの名前は伏せる）" : run.voices.name}（${n(run.voices.count)}件、${run.voices.sensitivity}${run.voices.publishable ? "、公開可" : "、公開不可"}${run.voices.license ? `、${run.voices.license}` : ""}）` : ""],
    ["声のファイルのハッシュ", run.voices?.sha256 ?? "（記録なし）"],
    ["索引", run.index ? `${run.index.dir}（ID ${run.index.id ?? "記録なし"}、制度 ${run.index.programs}件、文書 ${run.index.docs ?? "?"}件、単位 ${run.index.units ?? "?"}件、${run.index.embeddingModel}${run.index.dtype ? ` ${run.index.dtype}` : ""}）` : ""],
    ["設定", run.config ? `${run.config.path ?? ""}（ハッシュ ${run.config.sha256.slice(0, 16)}）` : "（記録なし）"],
    ["困りごとに分けたか", run.split === undefined ? "" : run.split ? "分けた" : "分けない"],
  ];
  const models = run.config?.models ?? (run as { models?: Record<string, string> }).models;
  const prompts = run.config?.prompts ?? (run as { prompts?: Record<string, string> }).prompts;
  const settings = run.config?.settings;
  const llm = run.llm;
  return `<table class="kv">${kv.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>
<h3>モデル</h3>
<table><tr><th>工程</th><th>モデル</th><th>effort</th><th>思考</th></tr>${Object.entries(models ?? {}).map(([k, v]) => typeof v === "string" ? `<tr><td>${esc(k)}</td><td>${esc(v)}</td><td></td><td></td></tr>` : `<tr><td>${esc(k)}</td><td>${esc(v.model)}</td><td>${esc(v.effort)}</td><td>${esc(v.thinking ?? "")}</td></tr>`).join("")}</table>
<h3>プロンプト</h3>
<table><tr><th>名前</th><th>版</th><th>ファイル</th><th>本文のハッシュ</th></tr>${Object.entries(prompts ?? {}).map(([k, v]) => typeof v === "string" ? `<tr><td>${esc(k)}</td><td>${esc(v)}</td><td></td><td></td></tr>` : `<tr><td>${esc(k)}</td><td>${esc(v.version)}</td><td>${esc(v.file)}</td><td><code>${esc(v.sha256)}</code></td></tr>`).join("")}</table>
${settings ? `<h3>検索と判定の設定</h3><table class="kv">
<tr><th>分割</th><td>${esc(settings.split.style ?? "v1")}</td></tr>
<tr><th>HyDE</th><td>${esc(`${settings.hyde.mode}、${settings.hyde.count}件、${settings.hyde.combine}`)}</td></tr>
<tr><th>検索</th><td>${esc(`RRF k=${settings.search.rrfK}、判定に渡す ${settings.search.judgeTopK}件（広げるとき ${settings.search.researchTopK}件）${settings.search.weights ? `、重み ${JSON.stringify(settings.search.weights)}` : ""}`)}</td></tr>
<tr><th>判定</th><td>${esc(JSON.stringify(settings.judge))}</td></tr>
</table>` : ""}
${llm ? `<h3>LLM の呼び出し（この実行で新たに呼んだ分。キャッシュから返した分は含まない）</h3>
<p>${n(llm.calls)}回${llm.batch ? "（バッチ）" : ""}。費用の見積もり ${llm.costUsd == null ? "（単価の分からないモデルがあり出せません）" : `${llm.costUsd.toFixed(3)} USD`}（トークン数と公開の単価からの概算で、請求額ではありません）</p>
<table><tr><th>工程</th><th>モデル</th><th>呼び出し</th><th>入力</th><th>出力</th><th>キャッシュ書き込み</th><th>キャッシュ読み込み</th><th>単価が上がる大きさ</th><th>USD</th></tr>
${llm.byStage.map((s) => `<tr><td>${esc(s.stage)}</td><td>${esc(s.model)}</td><td class="num">${n(s.calls)}</td><td class="num">${n(s.input)}</td><td class="num">${n(s.output)}</td><td class="num">${n(s.cacheWrite)}</td><td class="num">${n(s.cacheRead)}</td><td class="num">${n(s.longCalls)}</td><td class="num">${s.costUsd.toFixed(3)}</td></tr>`).join("")}</table>` : ""}`;
}

function sourcesSection(s: Summary, results: VoiceResult[], ix: ProgramIndex, min = 1): string {
  // 制度ごとに、内容が合うと判定された元の声の数（少ない制度は、集計だけの版では名前も出さない）
  const voices = new Map<string, Set<string>>();
  const add = (id: string, v: string) => voices.set(id, (voices.get(id) ?? new Set<string>()).add(v));
  for (const r of results) for (const j of r.judgments) if (j.content_fit === "yes" || j.content_fit === "partial") add(j.id, r.voiceId ?? r.id);
  const used = new Set<string>([...voices.keys()].filter((id) => (voices.get(id)?.size ?? 0) >= min));
  const hiddenN = voices.size - used.size;
  const ps = [...used].flatMap((id) => ix.byId.get(id) ?? []).sort((a, b) => a.name.localeCompare(b.name, "ja"));
  return `<p>このレポートで、内容が合うと判定された制度（${ps.length}件${hiddenN ? `。声が ${min} 未満の制度 ${hiddenN}件は伏せる` : ""}）。制度データの全体は ${ix.programs.length}件。</p>
<table><tr><th>制度</th><th>出典</th></tr>${ps.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.sources.map((src) => `<a href="${esc(src.url)}" rel="noopener noreferrer">${esc(src.title ?? src.url)}</a>${src.fetched_at ? `（取得 ${esc(src.fetched_at)}）` : ""}`).join("<br>")}</td></tr>`).join("")}</table>`;
}

export function renderReport(results: VoiceResult[], ix: ProgramIndex, run: Partial<RunRecord> | undefined, opt: ReportOptions = {}): { html: string; summary: Summary } {
  const s = summarize(results, ix, opt.judgeTopK ?? run?.config?.settings.search.judgeTopK ?? 10);
  const aggregateOnly = !!opt.aggregateOnly;
  const publishable = run?.voices?.publishable ?? false;
  const title = `照合のレポート：${(aggregateOnly ? opt.title : run?.voices?.name) ?? "（名前なし）"}`;
  // 集計だけのレポートには、困りごとごとの行（id・主題・区分・判定）を入れない（配る前提のため）
  const data = aggregateOnly ? "[]" : JSON.stringify(rows(results, ix, false)).replace(/</g, "\\u003c");
  const fitTotal = s.requirementWalls.reduce((a, w) => a + w.pairs, 0);
  // 集計だけのレポートは配る前提なので、件数の少ない行を伏せる（少数の事情は本人が特定されやすい）
  const MIN = aggregateOnly ? Math.max(1, opt.minCount ?? 3) : 1;
  // 伏せる基準は、元の声の数（1つの声が複数の困りごとに分かれても1と数える）
  const walls = s.requirementWalls.filter((w) => w.count >= MIN).map((w) => ({ ...w, requirements: w.requirements.filter((r) => (r.voices ?? r.count) >= MIN) }));
  const undecided = s.undecided.filter((u) => (u.voices ?? u.pairs) >= MIN).map((u) => ({ ...u, deciding: u.deciding.filter((d) => (d.voices ?? d.count) >= MIN) }));
  // 区分の表の小さな数は「N 未満」と書く（集計だけの版）
  const cnt = (v: number | undefined) => (v && v < MIN ? `${MIN} 未満` : n(v ?? 0));
  const share = (v: number | undefined, t: number) => (v && v < MIN ? "—" : pct(v ?? 0, t));
  const hidden = (k: number) => (MIN > 1 ? `<p class="muted">声が ${MIN} 人未満の行（制度 ${n(k)}件と、${MIN} 人未満の要件・事実）は、本人が特定されないよう伏せています。</p>` : "");

  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root { --bg:#fff; --fg:#1b1f24; --muted:#5b6470; --line:#d9dee4; --head:#f4f6f8; --accent:#1f5fbf; --warn-bg:#fff4e5; --warn-line:#f0b45b; }
@media (prefers-color-scheme: dark) { :root { --bg:#16191d; --fg:#e6e9ec; --muted:#9aa4ae; --line:#323840; --head:#1f2328; --accent:#7fb0ff; --warn-bg:#3a2a12; --warn-line:#a8762c; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.7 system-ui, "Hiragino Sans", "Yu Gothic UI", "Meiryo", sans-serif; }
main { max-width: 1100px; margin: 0 auto; padding: 24px 20px 64px; }
h1 { font-size: 1.6rem; margin: 0 0 4px; }
h2 { font-size: 1.25rem; margin: 40px 0 8px; padding-bottom: 4px; border-bottom: 1px solid var(--line); }
h3 { font-size: 1.02rem; margin: 20px 0 6px; }
p.lead, .muted { color: var(--muted); }
.banner { background: var(--warn-bg); border: 1px solid var(--warn-line); border-radius: 6px; padding: 10px 14px; margin: 16px 0; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin: 16px 0; }
.card { border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; }
.card .v { font-size: 1.6rem; font-weight: 600; font-variant-numeric: tabular-nums; }
.card .k { color: var(--muted); font-size: .85rem; }
table { border-collapse: collapse; width: 100%; margin: 8px 0; font-size: .92rem; }
th, td { border-bottom: 1px solid var(--line); padding: 6px 8px; text-align: left; vertical-align: top; }
th { background: var(--head); font-weight: 600; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
table.kv th { width: 200px; }
a { color: var(--accent); }
code { font-size: .85em; }
.controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0; }
.controls select, .controls input { font: inherit; padding: 4px 8px; border: 1px solid var(--line); border-radius: 4px; background: var(--bg); color: var(--fg); }
.pill { display: inline-block; padding: 0 6px; border-radius: 4px; border: 1px solid var(--line); font-size: .82rem; white-space: nowrap; }
.ng { color: #c0392b; } .ok { color: #1e8449; } .unknown { color: var(--muted); }
@media (prefers-color-scheme: dark) { .ng { color: #ff8a7a; } .ok { color: #7ee2a8; } }
ul.j { margin: 0; padding-left: 1.1em; }
</style>
</head>
<body>
<main>
<h1>${esc(title)}</h1>
<p class="lead">人々の声と制度を照合し、漏れの候補を出した結果です。判定は「漏れの候補」で、対象と確定するものではありません。最後は人が確かめてください。</p>
${aggregateOnly ? "" : publishable ? "" : `<div class="banner"><strong>公開できないデータから作ったレポートです。</strong>このファイルを配布・公開しないでください（声のデータの利用条件）。</div>`}
${opt.banner ? `<div class="banner">${esc(opt.banner)}</div>` : ""}
${aggregateOnly ? `<div class="banner">集計だけの版です。声の原文、一件ずつの困りごとの言い換え、判定の理由は載せていません。声が ${MIN} 人未満の行は伏せています。渡してよい範囲（庁内だけ、など）は、現場の決まりに従ってください。</div>` : ""}

<div class="cards">
  <div class="card"><div class="v">${n(s.voices)}</div><div class="k">声</div></div>
  <div class="card"><div class="v">${n(s.total)}</div><div class="k">${s.byVoice ? "困りごと（と、困りごとのなかった声）" : "照合した声"}</div></div>
  <div class="card"><div class="v">${n(s.requirementWalls.length)}</div><div class="k">要件の壁が出た制度</div></div>
  <div class="card"><div class="v">${cnt(s.refused)}</div><div class="k">判定不能</div></div>
</div>

<h2>1. 区分ごとの件数</h2>
<p class="muted">区分は判定の結果から規則で決めています（設計書 3章）。${s.byVoice ? "「声の件数」は、その区分の困りごとを1つでも含む声の数です（1つの声に複数の困りごとがあるため、足しても声の数になりません）。" : ""}</p>
<table><tr><th>区分</th><th>意味</th><th class="num">件数</th><th class="num">割合</th>${s.byVoice ? `<th class="num">声の件数</th>` : ""}</tr>
${CATEGORIES.filter((c) => s.byCategory[c] || s.byVoice?.containing[c]).map((c) => `<tr><td>${esc(c)}</td><td>${esc(DESCRIPTIONS[c])}</td><td class="num">${cnt(s.byCategory[c])}</td><td class="num">${share(s.byCategory[c], s.total)}</td>${s.byVoice ? `<td class="num">${cnt(s.byVoice.containing[c])}</td>` : ""}</tr>`).join("")}
</table>
<p class="muted">候補を広げて判定し直したもの: ${n(s.researched)}件（漏れになりそうなときは、検索の件数を増やして判定し直します）。</p>

<h2>2. 要件の壁</h2>
<p class="muted">内容は合うのに、要件で外れると判定された制度です。「声」は外れた元の声の数、「組」は外れた（困りごと × 制度）の数と、内容が合うと判定された組の数です。外れた要件は、判定が制度の要件の原文から引用したものです。</p>
${walls.length ? `<table><tr><th>制度</th><th class="num">声</th><th class="num">組（外れた / 合った）</th><th>外れた要件（多い順）</th></tr>
${walls.map((w) => `<tr><td>${esc(w.programName)}</td><td class="num">${n(w.count)}</td><td class="num">${n(w.pairs)} / ${n(w.fitPairs)}（${pct(w.pairs, w.fitPairs)}）</td><td><ul class="j">${w.requirements.slice(0, 4).map((r) => `<li>${esc(r.text)}（${n(r.count)}）</li>`).join("")}</ul></td></tr>`).join("")}
</table><p class="muted">外れた組の合計: ${n(fitTotal)}</p>` : s.requirementWalls.length ? "" : "<p>要件の壁は出ませんでした。</p>"}
${hidden(s.requirementWalls.length - walls.length)}

<h2>3. 要件不明：何が分かれば決まるか</h2>
<p class="muted">内容は合うのに、要件を満たすかを決める事実が書かれていなかった組です。判定が書いた「何が分かれば決まるか」を、多い順に並べています。支援者が追加で聞くべきことの候補になります。</p>
${undecided.length ? `<table><tr><th>制度</th><th class="num">組</th><th>何が分かれば決まるか（多い順）</th></tr>
${undecided.slice(0, 30).map((u) => `<tr><td>${esc(u.programName)}</td><td class="num">${n(u.pairs)}</td><td><ul class="j">${u.deciding.slice(0, 4).map((d) => `<li>${esc(d.text)}（${n(d.count)}）</li>`).join("")}</ul></td></tr>`).join("")}
</table>${undecided.length > 30 ? `<p class="muted">ほか ${n(undecided.length - 30)}件の制度</p>` : ""}` : s.undecided.length ? "" : "<p>要件不明の組はありませんでした。</p>"}
${hidden(s.undecided.length - undecided.length)}

<h2>4. ③ 認知の漏れの内訳</h2>
<p class="muted">本人が制度を知らない、どこに聞けばよいか分からないと書いている困りごとです（声の中の表現から検出）。判定は、書かれていない事実を補って「対象になる」とすることがあるため、言い切れるものと、決め手の事実が書かれていないものを分けています。</p>
<table><tr><th>内訳</th><th class="num">件数</th></tr>
<tr><td>対象と言い切れる（区分 ③）</td><td class="num">${cnt(s.awareness.confirmed)}</td></tr>
<tr><td>内容は合うが、要件を決める事実が書かれていない</td><td class="num">${cnt(s.awareness.undetermined)}</td></tr>
</table>

${aggregateOnly ? "" : `<h2>5. ① 中身のある制度が見つからなかった困りごと</h2>
<p class="muted">判定が書いた、満たされていない困りごとの言い換えです（${n(s.unmet.length)}件）。声の原文ではありません。</p>
${s.unmet.length ? `<table><tr><th>主題</th><th>区分</th><th>満たされていない困りごと（言い換え）</th></tr>${s.unmet.map((u) => `<tr><td>${esc(u.topic ?? "")}</td><td>${esc(u.category)}</td><td>${esc(u.need)}</td></tr>`).join("")}</table>` : "<p>ありませんでした。</p>"}`}

<h2>${aggregateOnly ? "5" : "6"}. 困りごとごとの根拠</h2>
${aggregateOnly ? `<p>集計だけのレポートなので、困りごとごとの行（id、主題、区分、判定）は載せていません。根拠は、配らない方のレポート（--aggregate-only を付けずに作ったもの）で見てください。</p>` : `<p class="muted">困りごとごとに、内容が合うと判定された制度と、要件の判定です。${aggregateOnly ? "" : "困りごとの要約と判定の理由は LLM が書いた言い換えで、声の原文ではありません。"}</p>
<div class="controls">
  <label>区分 <select id="fcat"><option value="">すべて</option>${CATEGORIES.filter((c) => s.byCategory[c]).map((c) => `<option>${esc(c)}</option>`).join("")}</select></label>
  <label>絞り込み <input id="fq" type="search" placeholder="制度名・要件・言葉"></label>
  <span id="fcount" class="muted"></span>
</div>
<table id="rows"><thead><tr><th>id</th><th>区分</th><th>困りごと</th><th>内容が合う制度と要件の判定</th></tr></thead><tbody></tbody></table>`}

<h2>${aggregateOnly ? "6" : "7"}. 実行の記録</h2>
<p class="muted">同じ結果を作り直すための記録です。設定・プロンプト・索引・声のファイルのハッシュが同じなら、同じ手順で照合しています。</p>
${runSection(run, aggregateOnly)}

<h2>${aggregateOnly ? "7" : "8"}. 制度の出典</h2>
${sourcesSection(s, results, ix, MIN)}

<h2>${aggregateOnly ? "8" : "9"}. 限界</h2>
<ul>
<li>判定は LLM によるもので、誤りがあります。既知の漏れのベンチマーク（架空の相談）では、要件の壁を 30件中 26〜27件見つけ、偽の壁は 0件でした。遠回しに書かれた事実からの壁は 30件中 11〜14件にとどまります</li>
<li>決め手の事実が書かれていないのに、事実を補って「対象になる」と判定することがあります（ベンチマークで 30件中 9件）。③ の数は多めに出るおそれがあります</li>
<li>検索で候補を絞ってから判定するため、合う制度を拾い損ねることがあります（実際の困りごとで、合う制度の約 94% が上位 20件に入りました）</li>
<li>声の多さは、当事者全体の割合を表しません。「こういう視点で困っている人がいる」ことを示すものとして読んでください</li>
<li>制度データは、索引を作った時点のものです。改正を反映していないことがあります</li>
</ul>
</main>
<script type="application/json" id="data">${data}</script>
<script>
(() => {
  const rows = JSON.parse(document.getElementById("data").textContent);
  const tbody = document.querySelector("#rows tbody");
  if (!tbody) return; // 集計だけのレポートには、困りごとごとの表が無い
  const fcat = document.getElementById("fcat"), fq = document.getElementById("fq"), fcount = document.getElementById("fcount");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const label = { ok: "満たす", ng: "外れる", unknown: "不明" };
  const fit = { yes: "合う", partial: "一部合う" };
  const text = (r) => [r.id, r.topic, r.category, r.needs, r.unmet, ...r.judgments.flatMap((j) => [j.program, j.reason, ...j.failed, ...j.deciding])].join(" ").toLowerCase();
  const idx = rows.map(text);
  const render = () => {
    const c = fcat.value, q = fq.value.trim().toLowerCase();
    const shown = rows.filter((r, i) => (!c || r.category === c) && (!q || idx[i].includes(q)));
    fcount.textContent = shown.length + " / " + rows.length + " 件";
    tbody.innerHTML = shown.slice(0, 500).map((r) => "<tr><td><code>" + esc(r.id) + "</code></td><td>" + esc(r.category) + (r.unaware ? ' <span class="pill">知らない</span>' : "") + "</td><td>" + esc(r.needs || r.unmet) + "</td><td>" +
      (r.judgments.length ? '<ul class="j">' + r.judgments.map((j) => "<li><strong>" + esc(j.program) + "</strong> " + esc(fit[j.fit] || j.fit) + ' / <span class="' + esc(j.eligibility) + '">' + esc(label[j.eligibility] || j.eligibility) + "</span>" +
        (j.failed.length ? "<br>外れた要件: " + j.failed.map(esc).join(" / ") : "") + (j.deciding.length ? "<br>決め手: " + j.deciding.map(esc).join(" / ") : "") + (j.reason ? '<br><span class="muted">' + esc(j.reason) + "</span>" : "") + "</li>").join("") + "</ul>" : '<span class="muted">なし</span>') + "</td></tr>").join("") +
      (shown.length > 500 ? '<tr><td colspan="4" class="muted">先頭の 500件だけ表示しています。絞り込んでください</td></tr>' : "");
  };
  fcat.addEventListener("change", render);
  fq.addEventListener("input", render);
  render();
})();
</script>
</body>
</html>
`;
  return { html, summary: s };
}
