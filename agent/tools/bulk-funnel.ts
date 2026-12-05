// 声ごとの照合（guide/bulk.md 4.7）：クラスタではなく、困りごと一件ずつを文書に照らし、応えられていないものだけで話題を作る。
// bulk.ts の extract・items・embed（・rhyde・cluster）の後に回す。設定は bulk.config.json の funnel 欄（省けば既定）。
//
// 使い方：npx tsx agent/tools/bulk-funnel.ts <段> [サブ] [--config bulk.config.json] [--dir 名前] [--n 件数]
//   judge prep|run|collect     困りごと × 文書の項目（全部）で、あり／一部／なしを一件ずつ判定（安いモデルの一括処理）
//   gold prep|check            判定の正しさ：標本を強いエージェントが文書を辿って判定し直し、一致を出す（サブエージェント）
//   topics                     残り（どの文書にも「あり」が無い困りごと）から、話題の候補を何回かに分けて足していく（強いモデル）
//   assign prep|run|collect    残り × 話題の候補（複数可・該当なし可）を一件ずつ当てはめる（安いモデルの一括処理）
//   select                     当てはめの結果から、話題を選ぶ（少なすぎるものを落とし、重なるものをまとめ、被覆で選ぶ。手元）
//   merge                      まとめる話題の名前と説明を書き直す（強いモデル。声は渡さない）
//   summarize                  話題ごとの要約。主張ごとに根拠の困りごとの id を付ける（強いモデル）
//   check prep|run|collect     話題への当てはまり（純度）と、要約の主張の裏付けを、安いモデルで確かめる
//   classify                   LLM の当てはめを正解にして、埋め込みの上の軽い分類器を学ばせ、一致を出す（手元。TnT-LLM）
//   report                     集計（funnel/results.json、funnel/report.md）
// --dir を付けると、judge・assign の答えを別のフォルダに書く（揺れの測定。--n で件数を絞る）。
// 声の文は、どの段でも表示しない（数だけ）。
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { callJson, runBatch, useLlm } from "./bulk-batch.ts";
import { type BulkConfig, ensureDir, loadConfig, loadVecs, makeRand, pad, readJson, readJsonl, record, writeJson, writeJsonl } from "./bulk-lib.ts";

type Unit = { uid: string; t: string; flags?: Record<string, unknown> };
type Item = { id: string; doc: string; title: string; parent: string | null; text: string };
type Verdict = "あり" | "一部" | "なし";
type Judge = Record<string, { v: Verdict; ids: string[] }>;
type Topic = { id: string; name: string; desc: string; include: string; exclude: string; round?: number; from?: string[] };

const { values: opt, positionals: pos } = parseArgs({ allowPositionals: true, options: { config: { type: "string" }, dir: { type: "string" }, n: { type: "string" }, from: { type: "string" }, model: { type: "string" }, effort: { type: "string" }, per: { type: "string" }, format: { type: "string" }, screen: { type: "string" } } });
const [step, sub] = pos;
const ctx = loadConfig(opt.config ?? "bulk.config.json");
useLlm(ctx.cfg.llm);
const { cfg } = ctx;
const F = (...p: string[]) => join(ctx.run, "funnel", ...p);
const rel = (p: string) => relative(process.cwd(), p).replace(/\\/g, "/");
const fc = cfg.funnel ?? {};
const CHEAP = opt.model ?? fc.cheapModel ?? "claude-sonnet-5-5"; // Haiku は一件ずつの判定で「あり」を見落とした（guide/bulk.md 4.7.2）
const EFFORT = (opt.effort ?? fc.judgeEffort ?? "low") as "low" | "medium" | "high";
const JPER = +(opt.per ?? fc.judgePerFile ?? 40);
// short：項目の id は「あり」のときだけ書かせる。試すと「あり」が増えて残りの再現が落ち、答えも2割しか減らなかったので、既定は full
const JSHORT = (opt.format ?? fc.judgeFormat ?? "full") === "short";
const STRONG = fc.strongModel ?? "claude-opus-5-5";
const docKeys = cfg.documents.map((d) => d.key);
const bullets = (xs: string[] | undefined) => (xs ?? []).map((x) => `- ${x}`).join("\n");

const units = () => readJsonl<Unit>(join(ctx.run, "units.jsonl"));
const items = () => readJson<Item[]>(join(ctx.run, "policy", "items.json"));
function shuffle<T>(xs: T[], seed: number) {
  const r = makeRand(seed), a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
  return a;
}
function writeInputs(dir: string, rows: unknown[], per: number, head = "batch") {
  ensureDir(dir);
  let n = 0;
  for (let i = 0; i < rows.length; i += per) writeJsonl(join(dir, `${head}-${pad(++n, 4)}.input.jsonl`), rows.slice(i, i + per));
  return n;
}
/** 入力と答えを突き合わせる。答えの無い id・形の悪い答えを数え、やり直しの入力を書く */
function gather<A extends { id: string }>(dir: string, ok: (a: A) => boolean) {
  const got = new Map<string, A>(), asked: { id: string }[] = [];
  const files = readdirSync(dir).filter((f) => f.endsWith(".input.jsonl")).sort();
  for (const f of files) {
    const rows = readJsonl<{ id: string }>(join(dir, f));
    asked.push(...rows);
    const af = join(dir, f.replace(".input.jsonl", ".answer.json"));
    if (!existsSync(af)) continue;
    for (const a of readJson<A[]>(af)) if (rows.some((r) => r.id === a.id) && ok(a)) got.set(a.id, a);
  }
  const seen = new Set<string>(), missing: { id: string }[] = [];
  for (const r of asked) if (!seen.has(r.id)) { seen.add(r.id); if (!got.has(r.id)) missing.push(r); }
  return { got, missing, files: files.length };
}
function retryInputs(dir: string, missing: unknown[], per: number) {
  const k = readdirSync(dir).filter((f) => /^retry\d+-/.test(f)).map((f) => +f.slice(5, f.indexOf("-"))).reduce((a, b) => Math.max(a, b), 0) + 1;
  return writeInputs(dir, missing, per, `retry${k}`);
}

// ======================= judge：困りごと × 文書の項目 =======================
const criteria = () => {
  const c = cfg.rag?.criteria ?? {};
  return `- \`あり\`：${c.あり ?? "項目が、この困りごとの状況に直接応え、本人が自分のことだと分かる書き方になっている（対象と中身が合う）"}
- \`一部\`：${c.一部 ?? "関係する項目はあるが、一般的な書き方にとどまる、対象や状況の一部にしか合わない、本人が使える形になっていない（行政の側の体制だけを書いたものは、ここ）"}
- \`なし\`：${c.なし ?? "応える項目が見当たらない"}`;
};
function docsBody() {
  const its = items();
  return cfg.documents.map((d) => `## 文書 ${d.key}：${d.name}\n\n` + its.filter((i) => i.doc === d.key).map((i) => `### [${i.id}] ${i.title}\n${i.text.trim()}`).join("\n\n")).join("\n\n");
}
function judgeInstructions() {
  const body = docsBody();
  return `# 依頼：困りごと一件ずつを、文書の項目に照らす

${(cfg.rag?.context ?? cfg.extract.context).trim()}

入力は、声から取り出した困りごと（言い換えた文）です。1件ずつ、下に全文を載せた文書（${cfg.documents.map((d) => `${d.key}＝${d.name}`).join("、")}）が、その困りごとに応えているかを判定してください。

## 判定（文書ごと。この順に考える）
${JSHORT ? `1. まず、その文書の項目を見渡し、この困りごとに応えうる項目を探す。本人の言葉と文書の言葉は違うので、言い換えても当たるものを探す（例：「家に居場所がない」→ 家庭の悩みの相談先、虐待の項目）
2. \`v\`：見つけた項目の本文に照らして判定する
${criteria()}
3. \`ids\`：\`v\` が \`あり\` のときだけ、根拠の項目の id（[] の中の文字）を、合うものから最大3つ書く。\`一部\`・\`なし\` のときは [] にする` : `1. \`ids\`：まず、その文書の項目を見渡し、この困りごとに応えうる項目の id（[] の中の文字）を、合うものから最大3つ選ぶ。本人の言葉と文書の言葉は違うので、言い換えても当たるものを探す（例：「家に居場所がない」→ 家庭の悩みの相談先、虐待の項目）
2. \`v\`：選んだ項目の本文に照らして判定する
${criteria()}`}
- 1件ずつ独立に判断する。文書に書かれていないことを「ある」としない。似た言葉があるだけで「あり」にしない
${bullets(cfg.rag?.rules ?? cfg.extract.rules)}

## 答えの形
スキーマに合う JSON。items に、入力のすべての id について、入力と同じ順に1つずつ。

# 文書の全文（項目ごと）

${body}
`;
}
function judgeSchema() {
  const ids = { type: "array", items: { type: "string" } }, v = { type: "string", enum: ["あり", "一部", "なし"] };
  const d = JSHORT ? { type: "object", additionalProperties: false, required: ["v", "ids"], properties: { v, ids } } : { type: "object", additionalProperties: false, required: ["ids", "v"], properties: { ids, v } };
  return {
    type: "object", additionalProperties: false, required: ["items"],
    properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", ...docKeys], properties: { id: { type: "string" }, ...Object.fromEntries(docKeys.map((k) => [k, d])) } } } },
  };
}
const JD = () => F(opt.dir ?? "judge");
function judgePrep() {
  let us = units();
  if (opt.from) { const keep = new Set(Object.keys(readJson<object>(F(`${opt.from}.json`)))); us = us.filter((u) => keep.has(u.uid)); }
  if (opt.n) us = shuffle(us, ctx.seed + 7).slice(0, +opt.n).sort((a, b) => a.uid.localeCompare(b.uid));
  // --screen：安いモデルの判定で「あり」があるものは送らず、collect でその判定を使う（「あり」の取りこぼしが少なく、誤りも少ない場合だけ。guide/bulk.md 4.7.2）
  if (opt.screen) { const S = loadJudge(opt.screen); us = us.filter((u) => !S[u.uid] || isResidual(S[u.uid]!)); }
  const n = writeInputs(JD(), us.map((u) => ({ id: u.uid, t: u.t })), JPER);
  writeFileSync(join(JD(), "instructions.md"), judgeInstructions());
  console.log(`入力 ${n}ファイル（${us.length}件）と指示を書きました: ${rel(JD())}`);
}
async function judgeRun() {
  if (!existsSync(JD())) judgePrep();
  const r = await runBatch({ inDir: JD(), outDir: JD(), model: CHEAP, instructions: judgeInstructions(), schema: judgeSchema(), toAnswer: (x) => x.items, maxTokens: 16000, effort: EFFORT });
  record(ctx, "funnel-judge", { dir: opt.dir ?? "judge", effort: EFFORT, per: JPER, format: JSHORT ? "short" : "full", ...r });
  console.log(JSON.stringify(r, null, 1));
}
function judgeCollect() {
  const docOf = new Map(items().map((i) => [i.id, i.doc]));
  let badIds = 0;
  const { got, missing, files } = gather<{ id: string } & Record<string, { v: Verdict; ids: string[] }>>(JD(), (a) => docKeys.every((k) => a[k] && ["あり", "一部", "なし"].includes(a[k]!.v)));
  const out: Record<string, Judge> = {};
  for (const [id, a] of got) {
    const j: Judge = {};
    for (const k of docKeys) {
      const ids = [...new Set(a[k]!.ids)].filter((x) => docOf.get(x) === k);
      badIds += a[k]!.ids.length - ids.length;
      j[k] = { v: a[k]!.v, ids };
    }
    out[id] = j;
  }
  let screened = 0;
  if (opt.screen) {
    const S = loadJudge(opt.screen), asked = new Set([...got.keys(), ...missing.map((m) => m.id)]);
    for (const [id, j] of Object.entries(S)) if (!asked.has(id) && !isResidual(j)) { out[id] = j; screened++; }
  }
  writeJson(join(JD(), "..", `${opt.dir ?? "judge"}.json`), out, false);
  const retry = missing.length ? retryInputs(JD(), missing, JPER) : 0;
  const r = { files, judged: got.size, screened, missing: missing.length, retryFiles: retry, droppedIds: badIds };
  record(ctx, "funnel-judge-collect", { dir: opt.dir ?? "judge", ...r });
  console.log(JSON.stringify(r, null, 1));
  if (retry) console.log("答えの無い分のやり直しの入力を書きました。judge run をもう一度回す");
}
const loadJudge = (name = "judge") => readJson<Record<string, Judge>>(F(`${name}.json`));
const isResidual = (j: Judge) => !docKeys.some((k) => j[k]!.v === "あり");

// ======================= gold：強いエージェントで判定し直す（正しさ） =======================
function goldPrep() {
  const J = loadJudge(opt.dir ?? "judge"), n = +(opt.n ?? 150), per = 25;
  const U = new Map(units().map((u) => [u.uid, u]));
  const ids = Object.keys(J).sort();
  const res = shuffle(ids.filter((i) => isResidual(J[i]!)), ctx.seed + 11).slice(0, Math.ceil(n / 2));
  const hit = shuffle(ids.filter((i) => !isResidual(J[i]!)), ctx.seed + 13).slice(0, n - res.length);
  const rows = shuffle([...res, ...hit], ctx.seed + 17).map((id) => ({ id, t: U.get(id)!.t }));
  const dir = F("gold");
  const files = writeInputs(dir, rows, per);
  const docs = cfg.documents.map((d) => `- ${d.key}＝${d.name}：原文 \`${rel(join(ctx.base, d.file))}\``).join("\n");
  writeFileSync(join(dir, "instructions.md"), `# 依頼：困りごと一件ずつを、文書を辿って判定する（正解づくり）

${(cfg.rag?.context ?? cfg.extract.context).trim()}

入力（\`<名前>.input.jsonl\`）は、声から取り出した困りごと（言い換えた文）です。1件ずつ、文書がその困りごとに応えているかを、**文書を自分で探して読んで**判定してください。あなたの答えは、安いモデルの判定を測る物差しになります。

## 照らす文書（ここに挙げたもののほかは読まない）
${docs}
- 項目に分けたもの：\`${rel(join(ctx.run, "policy", "items.json"))}\`（id・doc・title・text）。根拠は、この id で示す

## 一件ごとにすること
1. 困りごとに応えそうな言葉を、本人の言葉・制度の言葉・窓口や施策の名前で、いくつも Grep する
2. 見つけた項目の本文を読み、文書ごとに判定する
${criteria()}
3. 根拠の項目の id を、合うものから最大3つ

## 答えの形（\`<名前>.answer.json\`、JSON の配列だけ）
[{"id":"...",${docKeys.map((k) => `"${k}":{"v":"あり|一部|なし","ids":["..."]}`).join(",")}}]
入力のすべての id について、同じ順に。困りごとの文は答えに写さない。
`);
  console.log(`正解づくりの入力 ${files}ファイル（${rows.length}件：残り ${res.length}、「あり」のあるもの ${hit.length}）: ${rel(dir)}`);
  console.log(`サブエージェント（強いモデル）に1ファイルずつ：「${rel(join(dir, "instructions.md"))} を読み、${rel(dir)}/<名前>.input.jsonl を判定し、<名前>.answer.json に書く」`);
}
function agreement(A: Record<string, Judge>, B: Record<string, Judge>) {
  const ids = Object.keys(A).filter((i) => B[i]);
  const out: Record<string, unknown> = { n: ids.length };
  const kappa = (pairs: [string, string][], cats: string[]) => {
    const n = pairs.length; if (!n) return null;
    const po = pairs.filter(([a, b]) => a === b).length / n;
    const pe = cats.reduce((s, c) => s + (pairs.filter(([a]) => a === c).length / n) * (pairs.filter(([, b]) => b === c).length / n), 0);
    return { agree: +po.toFixed(3), kappa: pe === 1 ? null : +((po - pe) / (1 - pe)).toFixed(3) };
  };
  for (const k of docKeys) {
    const pairs = ids.map((i) => [A[i]![k]!.v, B[i]![k]!.v] as [string, string]);
    const ari = pairs.map(([a, b]) => [a === "あり" ? "1" : "0", b === "あり" ? "1" : "0"] as [string, string]);
    out[k] = { three: kappa(pairs, ["あり", "一部", "なし"]), ari: kappa(ari, ["1", "0"]) };
  }
  const res = ids.map((i) => [isResidual(A[i]!) ? "1" : "0", isResidual(B[i]!) ? "1" : "0"] as [string, string]);
  const tp = res.filter(([a, b]) => a === "1" && b === "1").length;
  out.residual = { ...kappa(res, ["1", "0"]), precision: +(tp / res.filter(([a]) => a === "1").length).toFixed(3), recall: +(tp / res.filter(([, b]) => b === "1").length).toFixed(3) };
  return out;
}
function goldCheck() {
  const dir = F("gold"), valid = new Set(items().map((i) => i.id));
  const { got, missing } = gather<{ id: string } & Judge>(dir, (a) => docKeys.every((k) => a[k] && ["あり", "一部", "なし"].includes(a[k]!.v)));
  const G: Record<string, Judge> = {};
  let bad = 0;
  for (const [id, a] of got) { G[id] = Object.fromEntries(docKeys.map((k) => { const ids = (a[k]!.ids ?? []).filter((x) => valid.has(x)); bad += (a[k]!.ids ?? []).length - ids.length; return [k, { v: a[k]!.v, ids }]; })); }
  writeJson(F("gold.json"), G, false);
  const r = { gold: got.size, missing: missing.length, droppedIds: bad, vsJudge: agreement(loadJudge(opt.dir ?? "judge"), G) };
  record(ctx, "funnel-gold", r);
  console.log(JSON.stringify(r, null, 1));
}

// ======================= topics：残りから話題の候補を足していく =======================
const topicSchema = {
  type: "object", additionalProperties: false, required: ["new", "modified"],
  properties: {
    new: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "desc", "include", "exclude"], properties: { name: { type: "string" }, desc: { type: "string" }, include: { type: "string" }, exclude: { type: "string" } } } },
    modified: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "name", "desc", "include", "exclude"], properties: { id: { type: "string" }, name: { type: "string" }, desc: { type: "string" }, include: { type: "string" }, exclude: { type: "string" } } } },
  },
};
const topicLine = (t: Topic) => `- [${t.id}] ${t.name}：${t.desc}\n  入れる：${t.include}\n  入れない：${t.exclude}`;
function topicsSystem() {
  return `# 依頼：困りごとの話題の一覧を作る

${(cfg.rag?.context ?? cfg.extract.context).trim()}

渡すのは、声から取り出した困りごと（言い換えた文）のうち、照らした文書（${cfg.documents.map((d) => d.name).join("、")}）のどれにも、直接応える項目が無かったものです。目的は、**文書が応えていない困りごとを、文書を直す人が手を打てる単位で、話題に分けること**です。

## 話題の形
- \`name\`：20字以内。どんな状況の、何が困るか
- \`desc\`：40〜100字。誰の、どんな状況で、何が足りないか
- \`include\`：この話題に入れる困りごとの基準（1〜2文）
- \`exclude\`：入れないもの、特に紛らわしい隣の話題との境目（1〜2文）

## 作り方
- 今の一覧と、新しい困りごとの束を渡す。束を読み、今の一覧に入らない困りごとがまとまってあれば、新しい話題を足す（new）
- 今の話題の名前・説明・基準を直したほうが束に合うなら、id を残して直す（modified）。直さないものは書かない
- 少し言い方が違うだけなら足さない。数は少なくても、文書を直す人にとって別の手当てが要る見方なら足す
- 粒度は「文書に1つの節や窓口を足せば応えられる」くらい。気持ちだけ（つらい、不安）でまとめず、何についての困りごとかで分ける
- あとで全件に当てはめ、重なるものはまとめ、少ないものは落とす。迷ったら分けて出してよい
- 困りごとの文を写さない。一般化して書く
${bullets(cfg.extract.rules)}
`;
}
async function topics() {
  const J = loadJudge(), U = new Map(units().map((u) => [u.uid, u]));
  const residual = shuffle(Object.keys(J).filter((i) => isResidual(J[i]!)).sort(), ctx.seed + 23);
  const size = fc.roundSize ?? 600, maxRounds = fc.maxRounds ?? 6;
  const file = F("topics-candidates.json");
  const st: { topics: Topic[]; rounds: { round: number; added: number; modified: number; cost: number }[] } = existsSync(file) ? readJson(file) : { topics: [], rounds: [] };
  for (let r = st.rounds.length; r < maxRounds; r++) {
    const batch = residual.slice(r * size, (r + 1) * size);
    if (!batch.length) break;
    const user = `## 今の一覧（${st.topics.length}個）\n${st.topics.map(topicLine).join("\n") || "（まだ無い）"}\n\n## 新しい困りごとの束（${batch.length}件）\n${batch.map((i) => `- ${U.get(i)!.t}`).join("\n")}`;
    const { data, cost } = await callJson<{ new: Omit<Topic, "id">[]; modified: Topic[] }>({ model: STRONG, system: topicsSystem(), user, schema: topicSchema, thinking: true });
    let mod = 0;
    for (const m of data.modified) { const t = st.topics.find((x) => x.id === m.id); if (t) { Object.assign(t, { name: m.name, desc: m.desc, include: m.include, exclude: m.exclude }); mod++; } }
    for (const n of data.new) st.topics.push({ id: `T${pad(st.topics.length + 1, 2)}`, ...n, round: r + 1 });
    st.rounds.push({ round: r + 1, added: data.new.length, modified: mod, cost: +cost.toFixed(3) });
    writeJson(file, st);
    console.log(`回 ${r + 1}：足した ${data.new.length}、直した ${mod}、計 ${st.topics.length}（$${cost.toFixed(3)}）`);
    // 出尽くした：新しい話題が 0、または 2回続けて 1つ以下
    const last = st.rounds.slice(-2).map((x) => x.added);
    if (r >= 2 && (data.new.length === 0 || (last.length === 2 && last.every((a) => a <= 1)))) break;
  }
  record(ctx, "funnel-topics", { residual: residual.length, topics: st.topics.length, rounds: st.rounds });
}

// ======================= assign：残り × 話題の候補 =======================
const AD = () => F(opt.dir ?? "assign");
const topicFile = () => (existsSync(F("topics-final.json")) && sub !== "prep-candidates" ? F("topics-final.json") : F("topics-candidates.json"));
function assignInstructions(ts: Topic[]) {
  return `# 依頼：困りごとを話題に当てはめる

${(cfg.rag?.context ?? cfg.extract.context).trim()}

入力は、声から取り出した困りごと（言い換えた文）です。1件ずつ、下の話題のどれに当たるかを選んでください。

- 当たる話題の id を、合うものから最大3つ（\`topics\`）。「入れる」に合い、「入れない」に当たらないものだけ
- どれにも当たらなければ、\`topics\` を空にする。無理に当てはめない
- 1件ずつ独立に判断する

## 話題
${ts.map(topicLine).join("\n")}

## 答えの形
スキーマに合う JSON。items に、入力のすべての id について、入力と同じ順に1つずつ。
`;
}
const assignSchema = { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "topics"], properties: { id: { type: "string" }, topics: { type: "array", items: { type: "string" } } } } } } };
function assignPrepWith(dir: string, ids: string[], ts: Topic[]) {
  const U = new Map(units().map((u) => [u.uid, u]));
  const n = writeInputs(dir, ids.map((id) => ({ id, t: U.get(id)!.t })), fc.assignPerFile ?? 40);
  writeFileSync(join(dir, "instructions.md"), assignInstructions(ts));
  writeJson(join(dir, "topics.json"), ts);
  console.log(`入力 ${n}ファイル（${ids.length}件、話題 ${ts.length}）: ${rel(dir)}`);
}
function assignPrep() {
  const J = loadJudge();
  let res = Object.keys(J).filter((i) => isResidual(J[i]!)).sort();
  if (opt.n) res = shuffle(res, ctx.seed + 29).slice(0, +opt.n).sort();
  assignPrepWith(AD(), res, readJson<{ topics: Topic[] }>(F("topics-candidates.json")).topics);
}
async function assignRunWith(dir: string, label: string) {
  const ts = readJson<Topic[]>(join(dir, "topics.json"));
  const r = await runBatch({ inDir: dir, outDir: dir, model: CHEAP, instructions: assignInstructions(ts), schema: assignSchema, toAnswer: (x) => x.items, maxTokens: 8000 });
  record(ctx, "funnel-assign", { dir: label, ...r });
  console.log(JSON.stringify(r, null, 1));
}
async function assignRun() {
  if (!existsSync(AD())) assignPrep();
  await assignRunWith(AD(), opt.dir ?? "assign");
}
function assignCollectWith(dir: string, outFile: string, label: string) {
  const ts = new Set(readJson<Topic[]>(join(dir, "topics.json")).map((t) => t.id));
  let bad = 0;
  const { got, missing, files } = gather<{ id: string; topics: string[] }>(dir, (a) => Array.isArray(a.topics));
  const out: Record<string, string[]> = {};
  for (const [id, a] of got) { const k = [...new Set(a.topics.filter((t) => ts.has(t)))].slice(0, 3); bad += a.topics.length - k.length; out[id] = k; }
  writeJson(outFile, out, false);
  const retry = missing.length ? retryInputs(dir, missing, fc.assignPerFile ?? 40) : 0;
  const r = { files, assigned: got.size, none: Object.values(out).filter((x) => !x.length).length, missing: missing.length, retryFiles: retry, droppedIds: bad };
  record(ctx, "funnel-assign-collect", { dir: label, ...r });
  console.log(JSON.stringify(r, null, 1));
  if (retry) console.log("答えの無い分のやり直しの入力を書きました。run をもう一度回す");
}
function assignCollect() { assignCollectWith(AD(), F(`${opt.dir ?? "assign"}.json`), opt.dir ?? "assign"); }

// ======================= select：話題を選ぶ（GoalEx・TopicGPT の見直しを、数で） =======================
type SelectOpt = { assign: string; cands: string; outTopics: string; outUnits: string; log: string; minSupport: (n: number) => number; maxTopics: number; label: string };
function select() {
  selectWith({ assign: F("assign.json"), cands: join(F("assign"), "topics.json"), outTopics: F("topics-final.json"), outUnits: F("unit-topics.json"), log: F("select-log.txt"),
    minSupport: (N) => Math.max(fc.minSupport ?? 30, Math.round(N * (fc.minShare ?? 0.003))), maxTopics: fc.maxTopics ?? 100, label: "funnel-select" });
}
function selectWith(o: SelectOpt) {
  const A = readJson<Record<string, string[]>>(o.assign);
  const cands = readJson<Topic[]>(o.cands);
  const N = Object.keys(A).length;
  const members = new Map(cands.map((t) => [t.id, new Set(Object.keys(A).filter((u) => A[u]!.includes(t.id)))]));
  const minSupport = o.minSupport(N);
  const log: string[] = [];
  // 1) 少なすぎる候補を落とす
  let alive = cands.filter((t) => { const ok = members.get(t.id)!.size >= minSupport; if (!ok) log.push(`落とす ${t.id}（${members.get(t.id)!.size}件）`); return ok; }).map((t) => t.id);
  // 2) 重なる候補をまとめる（小さいほうの何割が大きいほうにも入るか）
  const groups = new Map(alive.map((id) => [id, [id]]));
  const thr = fc.mergeOverlap ?? 0.6;
  for (;;) {
    let best: [string, string, number] | null = null;
    const ids = [...groups.keys()];
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = members.get(ids[i]!)!, b = members.get(ids[j]!)!;
      const [s, l] = a.size <= b.size ? [a, b] : [b, a];
      let inter = 0; for (const u of s) if (l.has(u)) inter++;
      const c = inter / s.size;
      if (c >= thr && (!best || c > best[2])) best = [ids[i]!, ids[j]!, c];
    }
    if (!best) break;
    const [a, b, c] = best;
    const [keep, drop] = members.get(a)!.size >= members.get(b)!.size ? [a, b] : [b, a];
    groups.get(keep)!.push(...groups.get(drop)!); groups.delete(drop);
    for (const u of members.get(drop)!) members.get(keep)!.add(u);
    log.push(`まとめる ${drop} → ${keep}（重なり ${(c * 100).toFixed(0)}%）`);
  }
  alive = [...groups.keys()];
  // 3) 被覆で選ぶ：新しく覆う件数 − 重なりの罰 が最大のものから
  const chosen: string[] = [], covered = new Map<string, number>();
  const maxTopics = o.maxTopics, lambda = fc.overlapPenalty ?? 0.5;
  for (;;) {
    let best: [string, number] | null = null;
    for (const id of alive) {
      if (chosen.includes(id)) continue;
      let gain = 0, over = 0;
      for (const u of members.get(id)!) (covered.has(u) ? over++ : gain++);
      const score = gain - lambda * over;
      if (!best || score > best[1]) best = [id, score];
    }
    if (!best || best[1] < minSupport / 2 || chosen.length >= maxTopics) break;
    chosen.push(best[0]);
    for (const u of members.get(best[0])!) covered.set(u, (covered.get(u) ?? 0) + 1);
  }
  for (const id of alive) if (!chosen.includes(id)) log.push(`選ばない ${id}（新しく覆う件数が少ない）`);
  const byId = new Map(cands.map((t) => [t.id, t]));
  const final: Topic[] = chosen.map((id) => ({ ...byId.get(id)!, from: groups.get(id)! }));
  const unitTopics: Record<string, string[]> = {};
  for (const u of Object.keys(A)) unitTopics[u] = chosen.filter((id) => members.get(id)!.has(u));
  writeJson(o.outTopics, final);
  writeJson(o.outUnits, unitTopics, false);
  const none = Object.values(unitTopics).filter((x) => !x.length).length;
  const multi = Object.values(unitTopics).filter((x) => x.length > 1).length;
  const r = { residual: N, candidates: cands.length, minSupport, dropped: cands.length - [...groups.values()].flat().length, merged: [...groups.values()].flat().length - alive.length, chosen: chosen.length, none, noneShare: +(none / N).toFixed(3), multiShare: +(multi / N).toFixed(3), needRename: final.filter((t) => (t.from?.length ?? 1) > 1).length };
  writeFileSync(o.log, log.join("\n") + "\n");
  record(ctx, o.label, r);
  console.log(JSON.stringify(r, null, 1));
}

// ======================= merge：まとめた話題の名前と説明（声は渡さない） =======================
async function merge() { await mergeWith(F("topics-final.json"), join(F("assign"), "topics.json")); }
async function mergeWith(finalFile: string, candFile: string) {
  const final = readJson<Topic[]>(finalFile);
  const cands = new Map(readJson<Topic[]>(candFile).map((t) => [t.id, t]));
  let cost = 0;
  for (const t of final) {
    if ((t.from?.length ?? 1) < 2 || t.round === -1) continue;
    const { data, cost: c } = await callJson<{ name: string; desc: string; include: string; exclude: string }>({
      model: STRONG, thinking: false,
      system: "次の話題の候補は、当てはめの結果が大きく重なったので、1つにまとめます。全部を覆う1つの話題の name（20字以内）、desc（40〜100字）、include、exclude（各1〜2文）を書いてください。",
      user: t.from!.map((id) => topicLine(cands.get(id)!)).join("\n"),
      schema: { type: "object", additionalProperties: false, required: ["name", "desc", "include", "exclude"], properties: { name: { type: "string" }, desc: { type: "string" }, include: { type: "string" }, exclude: { type: "string" } } },
    });
    Object.assign(t, data, { round: -1 }); cost += c;
  }
  writeJson(finalFile, final);
  record(ctx, "funnel-merge", { renamed: final.filter((t) => t.round === -1).length, costUSD: +cost.toFixed(3) });
  console.log(`まとめた話題の名前を書き直しました（$${cost.toFixed(3)}）`);
}

// ======================= summarize：話題ごとの要約と、主張の根拠 =======================
async function summarize() { await summarizeWith(F("topics-final.json"), F("unit-topics.json"), F("summaries.json")); }
async function summarizeWith(finalFile: string, utFile: string, outFile: string) {
  const final = readJson<Topic[]>(finalFile), UT = readJson<Record<string, string[]>>(utFile);
  const U = new Map(units().map((u) => [u.uid, u]));
  const n = fc.summaryN ?? 60, out: Record<string, unknown> = existsSync(outFile) ? readJson(outFile) : {};
  let cost = 0;
  for (const t of final) {
    if (out[t.id]) continue;
    const mem = shuffle(Object.keys(UT).filter((u) => UT[u]!.includes(t.id)).sort(), ctx.seed + 31).slice(0, n);
    const { data, cost: c } = await callJson<{ summary: string; claims: { text: string; ids: string[] }[] }>({
      model: STRONG, thinking: false,
      system: `${(cfg.rag?.context ?? cfg.extract.context).trim()}\n\n話題に当てはめた困りごと（言い換えた文）の無作為の標本を渡します。この話題の要約を書いてください。\n- summary：2〜3文。どんな状況の人の、何が困るか、文書に何が足りないか\n- claims：要約を支える主張を3〜5個。各主張に、根拠の困りごとの id を2〜5個（渡した id だけ）\n- 標本に無いことを書かない。少数の見方も落とさない。「多くの」と書くのは標本の半分を超えるときだけ\n- 困りごとの文を写さない\n${bullets(cfg.extract.rules)}`,
      user: `## 話題\n${topicLine(t)}\n\n## 困りごと（${mem.length}件）\n${mem.map((u) => `- [${u}] ${U.get(u)!.t}`).join("\n")}`,
      schema: { type: "object", additionalProperties: false, required: ["summary", "claims"], properties: { summary: { type: "string" }, claims: { type: "array", items: { type: "object", additionalProperties: false, required: ["text", "ids"], properties: { text: { type: "string" }, ids: { type: "array", items: { type: "string" } } } } } } },
    });
    const okIds = new Set(mem);
    out[t.id] = { ...data, claims: data.claims.map((cl) => ({ ...cl, ids: cl.ids.filter((i) => okIds.has(i)) })), sample: mem.length };
    cost += c; writeJson(outFile, out);
    console.log(`${t.id} 済み（$${c.toFixed(3)}）`);
  }
  record(ctx, "funnel-summarize", { topics: final.length, costUSD: +cost.toFixed(3) });
}

// ======================= check：純度と、要約の主張の裏付け（安いモデル） =======================
// 純度：話題ごとに、当てはめた困りごと m 件と、当てはめなかった困りごと k 件を混ぜ、話題に当たるかを一件ずつ問う。
// クラスタの段（bulk.ts cluster・rag）の答えがあれば、クラスタの名前と説明にも同じことをして、比べる。
const CD = () => F("check");
type Probe = { id: string; group: string; kind: string; unit: string; member: boolean };
function checkPrep() {
  const U = new Map(units().map((u) => [u.uid, u]));
  const m = fc.checkMembers ?? 40, k = fc.checkOthers ?? 10;
  const groups: { group: string; kind: string; desc: string; members: string[]; pool: string[] }[] = [];
  const UT = readJson<Record<string, string[]>>(F("unit-topics.json"));
  const resIds = Object.keys(UT).sort();
  for (const t of readJson<Topic[]>(F("topics-final.json")))
    groups.push({ group: t.id, kind: "topic", desc: `${t.name}：${t.desc}`, members: resIds.filter((u) => UT[u]!.includes(t.id)), pool: resIds.filter((u) => !UT[u]!.includes(t.id)) });
  if (existsSync(XD("topics-final.json"))) {
    const XT = readJson<Record<string, string[]>>(XD("unit-topics.json")), xs = Object.keys(XT).sort();
    for (const t of readJson<Topic[]>(XD("topics-final.json")))
      groups.push({ group: t.id, kind: "except", desc: `${t.name}：${t.desc}`, members: xs.filter((u) => XT[u]!.includes(t.id)), pool: xs.filter((u) => !XT[u]!.includes(t.id)) });
  }
  const ucFile = join(ctx.run, "unit-cluster.json");
  if (existsSync(ucFile) && existsSync(join(ctx.run, "rag"))) {
    const UC = readJson<Record<string, string>>(ucFile), all = Object.keys(UC).sort();
    for (const f of readdirSync(join(ctx.run, "rag")).filter((f) => f.endsWith(".answer.json")).sort()) {
      const a = readJson<{ id: string; label: string; summary: string }>(join(ctx.run, "rag", f));
      groups.push({ group: a.id, kind: "cluster", desc: `${a.label}：${a.summary}`, members: all.filter((u) => UC[u] === a.id), pool: all.filter((u) => UC[u] !== a.id) });
    }
  }
  const probes: Probe[] = [];
  for (const g of groups) {
    const r = makeRand(ctx.seed + g.group.charCodeAt(0) * 1000 + +g.group.slice(1));
    const pickN = (xs: string[], n: number) => shuffle(xs, Math.floor(r() * 1e9)).slice(0, n);
    for (const u of pickN(g.members, m)) probes.push({ id: "", group: g.group, kind: g.kind, unit: u, member: true });
    for (const u of pickN(g.pool, k)) probes.push({ id: "", group: g.group, kind: g.kind, unit: u, member: false });
  }
  // 話題（クラスタ）ごとに1ファイル。中の順は混ぜる
  ensureDir(CD());
  let n = 0;
  for (const g of groups) {
    const ps = shuffle(probes.filter((p) => p.group === g.group && p.kind === g.kind), ctx.seed + 37).map((p, i) => ({ ...p, id: `${g.kind[0]}${g.group}-${pad(i, 2)}` }));
    writeJsonl(join(CD(), `${g.kind}-${g.group}.input.jsonl`), ps.map((p) => ({ id: p.id, t: U.get(p.unit)!.t })));
    writeJson(join(CD(), `${g.kind}-${g.group}.key.json`), { desc: g.desc, probes: ps });
    n++;
  }
  // 要約の主張
  if (existsSync(F("summaries.json"))) {
    const S = { ...readJson<Record<string, { claims: { text: string; ids: string[] }[] }>>(F("summaries.json")), ...(existsSync(XD("summaries.json")) ? readJson<Record<string, { claims: { text: string; ids: string[] }[] }>>(XD("summaries.json")) : {}) };
    const rows: { id: string; claim: string; evidence: string[] }[] = [];
    for (const [tid, s] of Object.entries(S)) s.claims.forEach((c, i) => rows.push({ id: `${tid}-${i}`, claim: c.text, evidence: c.ids.map((u) => U.get(u)!.t) }));
    writeJsonl(join(CD(), "claims.input.jsonl"), rows);
  }
  console.log(`確かめの入力 ${n}ファイル（話題・クラスタごと）と、要約の主張: ${rel(CD())}`);
}
const fitSchema = { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "fit"], properties: { id: { type: "string" }, fit: { type: "string", enum: ["はい", "いいえ"] } } } } } };
const claimSchema = { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "support"], properties: { id: { type: "string" }, support: { type: "string", enum: ["支える", "一部", "支えない"] } } } } } };
async function checkRun() {
  if (!existsSync(CD())) checkPrep();
  const base = (cfg.rag?.context ?? cfg.extract.context).trim();
  const desc = (name: string) => readJson<{ desc: string }>(join(CD(), `${name}.key.json`)).desc;
  const fitI = (name: string) => `${base}

入力は、声から取り出した困りごと（言い換えた文）です。1件ずつ、次の話題に当たるかを「はい／いいえ」で答えてください。話題の中心から外れるもの、別のことが主な困りごとのものは「いいえ」。

## 話題
${desc(name)}

## 答えの形
スキーマに合う JSON。items に、入力のすべての id について、同じ順に。`;
  const claimI = `${base}

入力は、要約の主張（claim）と、その根拠として挙げた困りごと（evidence）です。1件ずつ、根拠が主張を支えるかを答えてください。
- 支える：根拠の困りごとから、主張の中身が読み取れる
- 一部：主張の一部だけが読み取れる、または主張が根拠より強く言い過ぎている
- 支えない：根拠から読み取れない

## 答えの形
スキーマに合う JSON。items に、入力のすべての id について、同じ順に。`;
  const r = await runBatch({ inDir: CD(), outDir: CD(), model: CHEAP, maxTokens: 8000, toAnswer: (x) => x.items,
    instructions: (n) => (n === "claims" ? claimI : fitI(n)), schema: (n: string) => (n === "claims" ? claimSchema : fitSchema) });
  record(ctx, "funnel-check", r);
  console.log(JSON.stringify(r, null, 1));
}
function checkCollect() {
  const groups: Record<string, { kind: string; n: number; fitMembers: number; members: number; fitOthers: number; others: number }> = {};
  for (const f of readdirSync(CD()).filter((f) => f.endsWith(".key.json")).sort()) {
    const name = f.replace(".key.json", ""), af = join(CD(), `${name}.answer.json`);
    if (!existsSync(af)) continue;
    const key = readJson<{ probes: Probe[] }>(join(CD(), f)).probes, ans = new Map(readJson<{ id: string; fit: string }[]>(af).map((a) => [a.id, a.fit]));
    const g = (groups[name] = { kind: key[0]!.kind, n: 0, fitMembers: 0, members: 0, fitOthers: 0, others: 0 });
    for (const p of key) {
      const a = ans.get(p.id); if (!a) continue;
      g.n++;
      if (p.member) { g.members++; if (a === "はい") g.fitMembers++; } else { g.others++; if (a === "はい") g.fitOthers++; }
    }
  }
  const sum = (kind: string) => {
    const gs = Object.values(groups).filter((g) => g.kind === kind);
    if (!gs.length) return null;
    const purity = gs.map((g) => g.fitMembers / g.members).sort((a, b) => a - b);
    return {
      groups: gs.length,
      purity: +(gs.reduce((s, g) => s + g.fitMembers, 0) / gs.reduce((s, g) => s + g.members, 0)).toFixed(3),
      purityMedian: +purity[Math.floor(purity.length / 2)]!.toFixed(3),
      below60: purity.filter((p) => p < 0.6).length,
      outsideFit: +(gs.reduce((s, g) => s + g.fitOthers, 0) / gs.reduce((s, g) => s + g.others, 0)).toFixed(3),
    };
  };
  let claims: Record<string, number> | null = null;
  const cf = join(CD(), "claims.answer.json");
  if (existsSync(cf)) { claims = {}; for (const a of readJson<{ support: string }[]>(cf)) claims[a.support] = (claims[a.support] ?? 0) + 1; }
  const r = { topic: sum("topic"), except: sum("except"), cluster: sum("cluster"), claims };
  writeJson(F("check.json"), { summary: r, groups });
  record(ctx, "funnel-check-collect", r);
  console.log(JSON.stringify(r, null, 1));
}

// ======================= except：話題に入らなかった声から、小さな話題を作る =======================
// 数の多い話は目に入りやすく、自然と手が打たれる。制度が見落とすのは、件数で選ぶと落ちる小さな声。
// そこで、話題に入らなかった声だけで、件数の下限を低くして話題を作り直す（guide/bulk.md 4.7.5）。
const XD = (...p: string[]) => F("except", ...p);
function unassigned() { const UT = readJson<Record<string, string[]>>(F("unit-topics.json")); return Object.keys(UT).filter((u) => !UT[u]!.length).sort(); }
async function exceptTopics() {
  ensureDir(XD());
  const U = new Map(units().map((u) => [u.uid, u]));
  const pool = shuffle(unassigned(), ctx.seed + 51);
  const existing = readJson<Topic[]>(F("topics-final.json"));
  const size = fc.roundSize ?? 600, maxRounds = fc.exceptMaxRounds ?? 10;
  const file = XD("topics-candidates.json");
  const st: { topics: Topic[]; rounds: { round: number; added: number; modified: number; cost: number }[] } = existsSync(file) ? readJson(file) : { topics: [], rounds: [] };
  const system = `${topicsSystem()}
## この依頼の条件
- 渡す困りごとは、下の「既存の話題」のどれにも当てはまらなかったものです。既存の話題と同じ中身の話題は足さない
- **件数が少なくても足す。** 数件〜十数件でも、文書を直す人にとって別の手当てが要る見方なら、話題にする。まれな事情や、いくつもの事情が重なった状況こそ、見落とされやすい
- どの話題にもまとまらない単発の困りごとは、無理に話題にしない（あとで一件ずつ扱う）

## 既存の話題（${existing.length}個。足さない）
${existing.map((t) => `- ${t.name}：${t.desc}`).join("\n")}
`;
  for (let r = st.rounds.length; r < maxRounds; r++) {
    const batch = pool.slice(r * size, (r + 1) * size);
    if (!batch.length) break;
    const user = `## 今の一覧（${st.topics.length}個）\n${st.topics.map(topicLine).join("\n") || "（まだ無い）"}\n\n## 新しい困りごとの束（${batch.length}件）\n${batch.map((i) => `- ${U.get(i)!.t}`).join("\n")}`;
    const { data, cost } = await callJson<{ new: Omit<Topic, "id">[]; modified: Topic[] }>({ model: STRONG, system, user, schema: topicSchema, thinking: true });
    let mod = 0;
    for (const m of data.modified) { const t = st.topics.find((x) => x.id === m.id); if (t) { Object.assign(t, { name: m.name, desc: m.desc, include: m.include, exclude: m.exclude }); mod++; } }
    for (const n of data.new) st.topics.push({ id: `E${pad(st.topics.length + 1, 2)}`, ...n, round: r + 1 });
    st.rounds.push({ round: r + 1, added: data.new.length, modified: mod, cost: +cost.toFixed(3) });
    writeJson(file, st);
    console.log(`回 ${r + 1}：足した ${data.new.length}、直した ${mod}、計 ${st.topics.length}（$${cost.toFixed(3)}）`);
  }
  record(ctx, "funnel-except-topics", { unassigned: pool.length, topics: st.topics.length, rounds: st.rounds });
}
function exceptSelect() {
  selectWith({ assign: XD("assign.json"), cands: XD("assign", "topics.json"), outTopics: XD("topics-final.json"), outUnits: XD("unit-topics.json"), log: XD("select-log.txt"),
    minSupport: () => fc.exceptMinSupport ?? 10, maxTopics: fc.exceptMaxTopics ?? 100, label: "funnel-except-select" });
}
const exceptSteps: Record<string, () => unknown> = {
  topics: exceptTopics,
  "assign-prep": () => assignPrepWith(XD("assign"), unassigned(), readJson<{ topics: Topic[] }>(XD("topics-candidates.json")).topics),
  "assign-run": () => assignRunWith(XD("assign"), "except/assign"),
  "assign-collect": () => assignCollectWith(XD("assign"), XD("assign.json"), "except/assign"),
  select: exceptSelect,
  merge: () => mergeWith(XD("topics-final.json"), XD("assign", "topics.json")),
  summarize: () => summarizeWith(XD("topics-final.json"), XD("unit-topics.json"), XD("summaries.json")),
};

// ======================= singles：それでも残った声を、一件ずつ確かめ直し、重要度を見積もる =======================
// 件数では選ばない。強いモデルが文書の全文に照らし直し（判定の誤りは単発の声に集まりやすい）、
// 制度の対象になる困りごとか、どれだけ重いかを見る。並べるのは件数ではなく重要度の順。
const SD = () => F("singles");
type Importance = { level: "高" | "中" | "低"; severity: number; urgency: number; gap: number; specificity: number; reason: string };
type Single = { id: string; relevant: "はい" | "いいえ"; docs: Record<string, { v: Verdict; ids: string[] }>; importance: Importance; missing: string };
function singleIds() {
  const rest = unassigned();
  if (!existsSync(XD("unit-topics.json"))) return rest;
  const XT = readJson<Record<string, string[]>>(XD("unit-topics.json"));
  return rest.filter((u) => !(XT[u] ?? []).length);
}
function singlesInstructions() {
  return `# 依頼：どの話題にもまとまらなかった困りごとを、一件ずつ確かめ直し、重要度を見積もる

${(cfg.rag?.context ?? cfg.extract.context).trim()}

入力は、声から取り出した困りごと（言い換えた文）のうち、先の判定でどの文書にも「あり」が無く、ほかの困りごととも話題にまとまらなかったものです。件数が少ないことは、重要でないことを意味しません。まれな事情や、いくつもの事情が重なった状況は、制度が見落としやすいところです。1件ずつ独立に、次を答えてください。

## 1. relevant（制度の対象になる困りごとか）
- \`はい\`：公的な制度・施策・相談が扱いうる困りごととして読み取れる
- \`いいえ\`：意味が取れない、困りごとではない（雑談、感想、ほかの人への励ましなど）、まったく私的な好みの話

## 2. docs（文書ごとに照らし直す）
下に全文を載せた文書ごとに、まず応えうる項目の id を最大3つ選び（\`ids\`。言い換えても当たるものを探す）、次に判定する（\`v\`）
${criteria()}
- 文書に書かれていないことを「ある」としない。似た言葉があるだけで「あり」にしない
${bullets(cfg.rag?.rules ?? cfg.extract.rules)}

## 3. importance（重要度。件数ではなく、この1件の中身で見る）
- \`severity\`（0〜3）：放っておいたときの重さ。0＝暮らしへの影響が小さい、1＝日々の困難、2＝健康・生活の基盤・安全・学びや働く場を損なう、3＝命や身の安全に関わる、または深刻な被害を受けている
- \`urgency\`（0〜2）：0＝長い目で手当てすればよい、1＝近いうちに手当てが要る、2＝今すぐ手当てが要る
- \`gap\`（0〜2）：制度の隙間の深さ。0＝文書の書き方を変えれば届く、1＝扱いはありそうだが、条件・年齢・場面などで外れる、2＝どこにも扱いが無い
- \`specificity\`（0〜2）：状況と、足りない手当ての形が、どれだけ具体的に読み取れるか
- \`level\`：高／中／低。severity が 2 以上で、urgency か gap が 1 以上なら、まず「高」を考える。迷ったら1つ上にする（見落とすほうが損が大きい）
- \`reason\`：60字以内。なぜその重さか
${fc.importanceCriteria ? bullets(fc.importanceCriteria) + "\n" : ""}
## 4. missing（40〜80字）
文書に何が足りないか。どんな人の、どんな状況に、どんな手当て（相談先、要件の見直し、案内の一文など）が要るか。困りごとの文を写さない

## 答えの形
スキーマに合う JSON。items に、入力のすべての id について、入力と同じ順に1つずつ。

# 文書の全文（項目ごと）

${docsBody()}
`;
}
function singlesSchema() {
  const d = { type: "object", additionalProperties: false, required: ["ids", "v"], properties: { ids: { type: "array", items: { type: "string" } }, v: { type: "string", enum: ["あり", "一部", "なし"] } } };
  const imp = { type: "object", additionalProperties: false, required: ["severity", "urgency", "gap", "specificity", "level", "reason"], properties: { severity: { type: "integer" }, urgency: { type: "integer" }, gap: { type: "integer" }, specificity: { type: "integer" }, level: { type: "string", enum: ["高", "中", "低"] }, reason: { type: "string" } } };
  return { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "relevant", "docs", "importance", "missing"],
    properties: { id: { type: "string" }, relevant: { type: "string", enum: ["はい", "いいえ"] }, docs: { type: "object", additionalProperties: false, required: docKeys, properties: Object.fromEntries(docKeys.map((k) => [k, d])) }, importance: imp, missing: { type: "string" } } } } } };
}
function singlesPrep() {
  // 一件ずつの判定は、話題の作り直しに左右されない。前の判定（singles.json）がある声は使い回し、新しく残った声だけを送る
  if (existsSync(SD()) && readdirSync(SD()).some((f) => f.endsWith(".answer.json")))
    throw new Error(`${rel(SD())} に前の答えがある。別の場所へ移してから prep する（前の判定は singles.json から使い回す）`);
  const U = new Map(units().map((u) => [u.uid, u]));
  const prev = existsSync(F("singles.json")) ? readJson<Record<string, unknown>>(F("singles.json")) : {};
  const all = singleIds(), ids = all.filter((id) => !prev[id]);
  const n = writeInputs(SD(), ids.map((id) => ({ id, t: U.get(id)!.t })), fc.singlesPerFile ?? 10);
  writeFileSync(join(SD(), "instructions.md"), singlesInstructions());
  console.log(`入力 ${n}ファイル（${ids.length}件。前の判定を使い回す ${all.length - ids.length}件）: ${rel(SD())}`);
}
async function singlesRun() {
  if (!existsSync(SD())) singlesPrep();
  const model = opt.model ?? fc.singlesModel ?? CHEAP, effort = (opt.effort ?? fc.singlesEffort ?? "medium") as "low" | "medium" | "high";
  const r = await runBatch({ inDir: SD(), outDir: SD(), model, instructions: singlesInstructions(), schema: singlesSchema(), toAnswer: (x) => x.items, maxTokens: 16000, effort });
  record(ctx, "funnel-singles", { effort, ...r });
  console.log(JSON.stringify(r, null, 1));
}
function singlesCollect() {
  const docOf = new Map(items().map((i) => [i.id, i.doc]));
  const { got, missing, files } = gather<Single>(SD(), (a) => !!a.importance && docKeys.every((k) => a.docs?.[k]));
  type Out = Omit<Single, "id"> & { score: number };
  // 前の判定のうち、今も残っている声の分は使い回す
  const keep = new Set(singleIds()), prev = existsSync(F("singles.json")) ? readJson<Record<string, Out>>(F("singles.json")) : {};
  const out: Record<string, Out> = Object.fromEntries(Object.entries(prev).filter(([id]) => keep.has(id)));
  const reused = Object.keys(out).length;
  const clamp = (x: number, hi: number) => Math.max(0, Math.min(hi, Math.round(x)));
  for (const [id, a] of got) {
    const docs = Object.fromEntries(docKeys.map((k) => [k, { v: a.docs[k]!.v, ids: [...new Set(a.docs[k]!.ids)].filter((x) => docOf.get(x) === k) }]));
    const im = a.importance;
    const importance: Importance = { ...im, severity: clamp(im.severity, 3), urgency: clamp(im.urgency, 2), gap: clamp(im.gap, 2), specificity: clamp(im.specificity, 2) };
    out[id] = { relevant: a.relevant, docs, importance, missing: a.missing, score: importance.severity + importance.urgency + importance.gap + importance.specificity };
  }
  writeJson(F("singles.json"), out, false);
  const retry = missing.length ? retryInputs(SD(), missing, fc.singlesPerFile ?? 10) : 0;
  const vals = Object.values(out), relv = vals.filter((x) => x.relevant === "はい");
  const confirmed = relv.filter((x) => !docKeys.some((k) => x.docs[k]!.v === "あり"));
  const lv = (xs: typeof vals) => Object.fromEntries(["高", "中", "低"].map((l) => [l, xs.filter((x) => x.importance.level === l).length]));
  const r = { files, got: got.size, reused, missing: missing.length, retryFiles: retry, relevant: relv.length, confirmedNoAri: confirmed.length, levelAll: lv(vals), levelConfirmed: lv(confirmed) };
  record(ctx, "funnel-singles-collect", r);
  console.log(JSON.stringify(r, null, 1));
  if (retry) console.log("答えの無い分のやり直しの入力を書きました。singles run をもう一度回す");
}

// ======================= classify：埋め込みの上の軽い分類器（TnT-LLM） =======================
function classify() {
  const V = loadVecs(join(ctx.run, "emb", "units-t"));
  const UT = readJson<Record<string, string[]>>(F("unit-topics.json"));
  const final = readJson<Topic[]>(F("topics-final.json"));
  const ids = shuffle(Object.keys(UT).filter((u) => V.get(u)).sort(), ctx.seed + 41);
  const cut = Math.floor(ids.length * 0.8), train = ids.slice(0, cut), test = ids.slice(cut);
  const J = loadJudge();
  // 一対他のロジスティック回帰（特徴を標準化、ミニバッチの勾配法、L2、少ない側に重み）
  const d = V.dim, mu = new Float64Array(d), sd = new Float64Array(d);
  const allIds = Object.keys(J).filter((u) => V.get(u));
  for (const u of allIds) { const x = V.get(u)!; for (let i = 0; i < d; i++) mu[i]! += x[i]! / allIds.length; }
  for (const u of allIds) { const x = V.get(u)!; for (let i = 0; i < d; i++) sd[i]! += (x[i]! - mu[i]!) ** 2 / allIds.length; }
  for (let i = 0; i < d; i++) sd[i] = Math.sqrt(sd[i]!) || 1;
  const Z = new Map<string, Float64Array>();
  const z = (u: string) => { let v = Z.get(u); if (!v) { const x = V.get(u)!; v = Float64Array.from(x, (a, i) => (a - mu[i]!) / sd[i]!); Z.set(u, v); } return v; };
  function fit(pos: (u: string) => boolean, uids: string[]) {
    const w = new Float64Array(d + 1), lr = 0.05, l2 = 1e-3, r = makeRand(ctx.seed + 43);
    const P = uids.filter(pos).length, wPos = P ? (uids.length - P) / P : 1;
    for (let ep = 0; ep < 30; ep++) {
      const order = shuffle(uids, Math.floor(r() * 1e9));
      for (let s = 0; s < order.length; s += 64) {
        const g = new Float64Array(d + 1), bs = Math.min(64, order.length - s);
        for (const u of order.slice(s, s + 64)) {
          const x = z(u); let t = w[d]!; for (let i = 0; i < d; i++) t += w[i]! * x[i]!;
          const y = pos(u) ? 1 : 0, p = 1 / (1 + Math.exp(-t)), e = (p - y) * (y ? wPos : 1);
          for (let i = 0; i < d; i++) g[i]! += e * x[i]!; g[d]! += e;
        }
        for (let i = 0; i <= d; i++) w[i]! -= lr * (g[i]! / bs + (i < d ? l2 * w[i]! : 0));
      }
    }
    return (u: string) => { const x = z(u); let t = w[d]!; for (let i = 0; i < d; i++) t += w[i]! * x[i]!; return 1 / (1 + Math.exp(-t)); };
  }
  const prf = (pred: (u: string) => boolean, gold: (u: string) => boolean, us: string[]) => {
    let tp = 0, fp = 0, fn = 0;
    for (const u of us) { const p = pred(u), g = gold(u); if (p && g) tp++; else if (p) fp++; else if (g) fn++; }
    const pr = tp / (tp + fp || 1), rc = tp / (tp + fn || 1);
    return { tp, fp, fn, precision: +pr.toFixed(3), recall: +rc.toFixed(3), f1: +(pr + rc ? (2 * pr * rc) / (pr + rc) : 0).toFixed(3) };
  };
  const topicsOut: Record<string, unknown> = {};
  let TP = 0, FP = 0, FN = 0;
  for (const t of final) {
    const gold = (u: string) => UT[u]!.includes(t.id);
    const f = fit(gold, train);
    const m = prf((u) => f(u) > 0.5, gold, test);
    TP += m.tp; FP += m.fp; FN += m.fn;
    topicsOut[t.id] = { name: t.name, support: test.filter(gold).length, ...m };
  }
  const micro = { precision: +(TP / (TP + FP)).toFixed(3), recall: +(TP / (TP + FN)).toFixed(3) };
  // 文書ごとの「あり」と、残り（どれにも「あり」が無い）も、同じ分類器で再現できるか（全件で）
  const all = shuffle(Object.keys(J).filter((u) => V.get(u)).sort(), ctx.seed + 47), c2 = Math.floor(all.length * 0.8);
  const judgeOut: Record<string, unknown> = {};
  for (const k of [...docKeys, "residual"]) {
    const gold = k === "residual" ? (u: string) => isResidual(J[u]!) : (u: string) => J[u]![k]!.v === "あり";
    const f = fit(gold, all.slice(0, c2));
    judgeOut[k] = { share: +(all.filter(gold).length / all.length).toFixed(3), ...prf((u) => f(u) > 0.5, gold, all.slice(c2)) };
  }
  const r = { train: train.length, test: test.length, topicsMicro: { ...micro, f1: +((2 * micro.precision * micro.recall) / (micro.precision + micro.recall)).toFixed(3) }, judge: judgeOut };
  writeJson(F("classify.json"), { ...r, topics: topicsOut });
  record(ctx, "funnel-classify", r);
  console.log(JSON.stringify(r, null, 1));
}

// ======================= report：集計 =======================
function report() {
  const J = loadJudge(), N = Object.keys(J).length, U = new Map(units().map((u) => [u.uid, u]));
  const docs: Record<string, Record<string, number>> = {};
  for (const k of docKeys) { docs[k] = { あり: 0, 一部: 0, なし: 0 }; for (const j of Object.values(J)) docs[k]![j[k]!.v]!++; }
  const pct = (x: number, n = N) => +((100 * x) / n).toFixed(1);
  const residual = Object.keys(J).filter((u) => isResidual(J[u]!));
  // 段：「あり」の根拠の項目が、3つの道の上位に入ったか（困りごとごと）
  const candFile = join(ctx.run, "unit-cand.json");
  let tiers: Record<string, number> | null = null;
  if (existsSync(candFile)) {
    const C = readJson<Record<string, { direct: string[]; hyde: string[]; rhyde: string[] }>>(candFile);
    tiers = { 段1: 0, 段2: 0, 段3: 0 };
    for (const [u, j] of Object.entries(J)) for (const k of docKeys) {
      if (j[k]!.v !== "あり" || !j[k]!.ids.length || !C[u]) continue;
      const ids = j[k]!.ids, c = C[u]!;
      tiers[ids.some((i) => c.direct.includes(i)) ? "段1" : ids.some((i) => c.hyde.includes(i) || c.rhyde.includes(i)) ? "段2" : "段3"]!++;
    }
  }
  // クラスタの段の判定（クラスタの判定を困りごとに当てはめたもの）との一致
  let vsCluster: Record<string, unknown> | null = null;
  const ucFile = join(ctx.run, "unit-cluster.json");
  if (existsSync(ucFile) && existsSync(join(ctx.run, "rag"))) {
    const UC = readJson<Record<string, string>>(ucFile);
    const CA: Record<string, Record<string, { status: string }>> = {};
    for (const f of readdirSync(join(ctx.run, "rag")).filter((f) => f.endsWith(".answer.json"))) { const a = readJson<{ id: string; docs: Record<string, { status: string }> }>(join(ctx.run, "rag", f)); CA[a.id] = a.docs; }
    const asCluster: Record<string, Judge> = {};
    for (const u of Object.keys(J)) if (UC[u] && CA[UC[u]!]) asCluster[u] = Object.fromEntries(docKeys.map((k) => [k, { v: CA[UC[u]!]![k]!.status as Verdict, ids: [] }]));
    vsCluster = agreement(asCluster, J);
    const clRes = Object.values(asCluster).filter(isResidual).length;
    vsCluster.residualShareCluster = pct(clRes, Object.keys(asCluster).length);
  }
  // 旗の割合（残りとそれ以外）
  const flags: Record<string, unknown> = {};
  for (const f of cfg.extract.flags ?? []) {
    const on = (u: string) => { const v = U.get(u)?.flags?.[f.key]; return f.type === "bool" ? v === 1 : !!v; };
    const rs = new Set(residual);
    flags[f.key] = { residual: pct(residual.filter(on).length, residual.length), others: pct(Object.keys(J).filter((u) => !rs.has(u) && on(u)).length, N - residual.length) };
  }
  // クラスタごとの、旗の割合とマッチ率（どれかの文書に「あり」がある割合）。クラスタの段（4.6）の分け方があるときだけ。
  // 試運転では、旗（急ぎ・重さなど）の割合が低いクラスタほどマッチ率が低かった（knowhow 6.6 の 15）。散布図にして報告に載せる
  let byCluster: Record<string, unknown> | null = null;
  if (existsSync(ucFile)) {
    const UC = readJson<Record<string, string>>(ucFile);
    const names: Record<string, string> = {};
    const rr = join(ctx.run, "results.json");
    if (existsSync(rr)) for (const c of readJson<{ perCluster?: { id: string; label?: string }[] }>(rr).perCluster ?? []) names[c.id] = c.label ?? "";
    const members: Record<string, string[]> = {};
    for (const u of Object.keys(J)) if (UC[u]) (members[UC[u]!] ??= []).push(u);
    const fl = cfg.extract.flags ?? [];
    const on = (f: (typeof fl)[number], u: string) => { const v = U.get(u)?.flags?.[f.key]; return f.type === "bool" ? v === 1 : !!v; };
    const rows = Object.entries(members).map(([id, m]) => ({
      id, name: names[id] ?? "", n: m.length, match: pct(m.filter((u) => !isResidual(J[u]!)).length, m.length),
      flags: Object.fromEntries(fl.map((f) => [f.key, pct(m.filter((u) => on(f, u)).length, m.length)])),
    })).sort((a, b) => a.id.localeCompare(b.id));
    const corr = (a: number[], b: number[]) => {
      const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
      let ab = 0, aa = 0, bb = 0; for (let i = 0; i < n; i++) { ab += (a[i]! - ma) * (b[i]! - mb); aa += (a[i]! - ma) ** 2; bb += (b[i]! - mb) ** 2; }
      return aa && bb ? +(ab / Math.sqrt(aa * bb)).toFixed(2) : null;
    };
    byCluster = { clusters: rows, corrWithMatch: Object.fromEntries(fl.map((f) => [f.key, rows.length > 2 ? corr(rows.map((r) => r.flags[f.key] as number), rows.map((r) => r.match)) : null])) };
  }
  const topicsOut: unknown[] = [];
  if (existsSync(F("topics-final.json"))) {
    const UT = readJson<Record<string, string[]>>(F("unit-topics.json")), S = existsSync(F("summaries.json")) ? readJson<Record<string, { summary: string }>>(F("summaries.json")) : {};
    const ck = existsSync(F("check.json")) ? readJson<{ groups: Record<string, { fitMembers: number; members: number }> }>(F("check.json")).groups : {};
    for (const t of readJson<Topic[]>(F("topics-final.json"))) {
      const n = Object.values(UT).filter((x) => x.includes(t.id)).length, g = ck[`topic-${t.id}`];
      topicsOut.push({ id: t.id, name: t.name, n, ofResidual: pct(n, residual.length), ofAll: pct(n), purity: g ? +(g.fitMembers / g.members).toFixed(2) : null, summary: S[t.id]?.summary ?? null });
    }
    (topicsOut as { n: number }[]).sort((a, b) => b.n - a.n);
  }
  // 小さな話題と、個別の盲点（件数で選ばない層。guide/bulk.md 4.7.5）
  let small: Record<string, unknown> | null = null;
  if (existsSync(XD("topics-final.json"))) {
    const XT = readJson<Record<string, string[]>>(XD("unit-topics.json")), S = existsSync(XD("summaries.json")) ? readJson<Record<string, { summary: string }>>(XD("summaries.json")) : {};
    const ck = existsSync(F("check.json")) ? readJson<{ groups: Record<string, { fitMembers: number; members: number }> }>(F("check.json")).groups : {};
    const list = readJson<Topic[]>(XD("topics-final.json")).map((t) => {
      const n = Object.values(XT).filter((x) => x.includes(t.id)).length, g = ck[`except-${t.id}`];
      return { id: t.id, name: t.name, n, purity: g ? +(g.fitMembers / g.members).toFixed(2) : null, summary: S[t.id]?.summary ?? null };
    }).sort((a, b) => b.n - a.n);
    small = { pool: Object.keys(XT).length, covered: Object.values(XT).filter((x) => x.length).length, topics: list };
  }
  let singles: Record<string, unknown> | null = null;
  if (existsSync(F("singles.json"))) {
    const SG = readJson<Record<string, { relevant: string; docs: Judge; importance: { level: string } }>>(F("singles.json"));
    const vals = Object.values(SG), relv = vals.filter((x) => x.relevant === "はい"), conf = relv.filter((x) => isResidual(x.docs));
    const lv = (xs: typeof vals) => Object.fromEntries(["高", "中", "低"].map((l) => [l, xs.filter((x) => x.importance.level === l).length]));
    singles = { n: vals.length, relevant: relv.length, confirmedNoAri: conf.length, level: lv(conf) };
  }
  const res = {
    units: N, docs: Object.fromEntries(docKeys.map((k) => [k, { あり: pct(docs[k]!.あり!), 一部: pct(docs[k]!.一部!), なし: pct(docs[k]!.なし!) }])),
    residual: { n: residual.length, share: pct(residual.length) }, tiers, flags, vsCluster, byCluster,
    gold: existsSync(F("gold.json")) ? agreement(loadJudge(), readJson(F("gold.json"))) : null,
    stability: readdirSync(F()).filter((f) => /^judge-.+\.json$/.test(f)).map((f) => ({ dir: f, ...agreement(J, readJson(F(f))) })),
    topics: topicsOut, small, singles,
    check: existsSync(F("check.json")) ? readJson<{ summary: unknown }>(F("check.json")).summary : null,
    classify: existsSync(F("classify.json")) ? (({ topics: _t, ...x }) => x)(readJson<Record<string, unknown>>(F("classify.json"))) : null,
  };
  writeJson(F("results.json"), res);
  record(ctx, "funnel-report", { units: N, residual: residual.length, topics: topicsOut.length });
  console.log(JSON.stringify((({ topics: _t, small: _s, byCluster: bc, ...x }) => ({ ...x, byCluster: bc ? { clusters: (bc.clusters as unknown[]).length, corrWithMatch: bc.corrWithMatch } : null }))(res), null, 1));
}

function status() {
  const has = (...p: string[]) => existsSync(F(...p));
  const cnt = (d: string, s: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(s)).length : 0);
  const rows: [string, string][] = [
    ["judge", has("judge") ? `答え ${cnt(F("judge"), ".answer.json")}/${cnt(F("judge"), ".input.jsonl")}${has("judge.json") ? "、collect 済み" : ""}` : "まだ"],
    ["gold", has("gold") ? `答え ${cnt(F("gold"), ".answer.json")}/${cnt(F("gold"), ".input.jsonl")}` : "まだ"],
    ["topics", has("topics-candidates.json") ? `候補 ${readJson<{ topics: unknown[] }>(F("topics-candidates.json")).topics.length}` : "まだ"],
    ["assign", has("assign") ? `答え ${cnt(F("assign"), ".answer.json")}/${cnt(F("assign"), ".input.jsonl")}${has("assign.json") ? "、collect 済み" : ""}` : "まだ"],
    ["select", has("topics-final.json") ? `${readJson<unknown[]>(F("topics-final.json")).length}話題` : "まだ"],
    ["summarize", has("summaries.json") ? "済み" : "まだ"],
    ["check", has("check.json") ? "済み" : "まだ"],
    ["classify", has("classify.json") ? "済み" : "まだ"],
  ];
  for (const [k, v] of rows) console.log(`  ${k.padEnd(10)} ${v}`);
}

const pick = (m: Record<string, () => unknown>) => () => (m[sub ?? ""] ?? usage)();
const steps: Record<string, () => unknown> = {
  status, topics, select, merge, summarize, classify, report,
  judge: pick({ prep: judgePrep, run: judgeRun, collect: judgeCollect }),
  gold: pick({ prep: goldPrep, check: goldCheck }),
  assign: pick({ prep: assignPrep, run: assignRun, collect: assignCollect }),
  check: pick({ prep: checkPrep, run: checkRun, collect: checkCollect }),
  except: pick(exceptSteps),
  singles: pick({ prep: singlesPrep, run: singlesRun, collect: singlesCollect }),
};
function usage() { console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).slice(0, 15).map((l) => l.slice(3)).join("\n")); process.exitCode = 1; }
await (steps[step ?? ""] ?? usage)();
export type { BulkConfig };
