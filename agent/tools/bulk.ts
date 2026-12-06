// クラスタの照合（guide/bulk.md 4.6）：数千〜数十万件の声を、少数の文書に照らす道具。
// 分野に依らない。現場ごとのこと（声のファイルの列、文書、旗、指示の前置き）は設定ファイルに書く（agent/bulk.config.example.json）。
//
// 使い方：npx tsx agent/tools/bulk.ts <段> [サブ] [--config agent/bulk.config.json（省けば agent/bulk.config.json、無ければ一番上の bulk.config.json）]
//   status                     どの段まで済んだか
//   prepare                    クレンジングと標本（手元）
//   extract prep|run|collect   困りごとの取り出し（LLM。原文を読むのはこの段だけ）
//   items                      文書を項目に分ける（手元）
//   rhyde prep|run|collect     逆HyDE（LLM。項目の文だけを渡す）
//   embed [--only units-t,...] 埋め込み（手元。途中から再開できる）
//   cluster                    クラスタ（k-means）と3つの道の候補、クラスタの資料（手元）
//   rag prep|check             クラスタごとの Agentic RAG（サブエージェント）の指示と、答えの検め
//   report [html [md]]         集計とレポート（results.json、report.md、report.html）。html は書き足した md から図ごと HTML を作り直す
//   compare <答えA> <答えB>    2つの抽出の一致（κ）。安いモデルを強いモデルと比べる試し（4.6.3）
// run は、prep で指示と入力を書き、backend が batch なら API の一括処理で回す。agent なら、サブエージェントに渡す手順を表示する。
// 声の文は、どの段でも表示しない（数だけ）。
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { Embedder } from "../../src/embed.ts";
import { runBatch, useLlm } from "./bulk-batch.ts";
import {
  type BulkConfig, type Ctx, type Doc, copies, dot, ensureDir, flagsOf, kmeans, loadConfig, loadVecs, makeRand, pad, parseCsv,
  readJson, readJsonl, record, writeJson, writeJsonl,
} from "./bulk-lib.ts";
import { extractInstructions, extractSchema, ragInstructions, rhydeInstructions, rhydeSchema } from "./bulk-prompts.ts";
import { buildReport, htmlFromMd } from "./bulk-report.ts";

type Post = { sid: string; src: string; id: string; year: string; text: string };
type Answer = { sid: string; skip: string | null; units: { t: string; h?: string }[]; [flag: string]: unknown };
export type Unit = { uid: string; sid: string; src: string; year: string; t: string; h: string; flags: Record<string, number | string | null> };
export type Item = { id: string; doc: string; title: string; parent: string | null; text: string };

const { values: opt, positionals: pos } = parseArgs({ allowPositionals: true, options: { config: { type: "string" }, only: { type: "string" } } });
const [step, sub, ...rest] = pos;
const ctx = loadConfig(opt.config);
useLlm(ctx.cfg.llm);
const { cfg, run } = ctx;
const P = (...p: string[]) => join(run, ...p);
const rel = (p: string) => relative(process.cwd(), p).replace(/\\/g, "/");

// ======================= prepare：クレンジングと標本 =======================
const JP = /[぀-ヿ一-鿿]/g;
function normalize(t: unknown) {
  let s = String(t ?? "").normalize("NFKC").replace(/\r/g, "").trim();
  // 1字ずつ空白で区切った書き方をつなぐ
  const toks = s.split(/[ 　]+/);
  if (toks.length >= 6 && toks.filter((x) => [...x].length === 1).length / toks.length > 0.6) s = toks.join("");
  return s.replace(/[ 　]{2,}/g, " ").replace(/\n{3,}/g, "\n\n");
}
function whyExclude(s: string, c: NonNullable<BulkConfig["clean"]>) {
  const body = s.replace(/\s/g, ""), len = [...body].length;
  if (len < (c.minChars ?? 10)) return `短い（${c.minChars ?? 10}字未満）`;
  if ((c.dropUrl ?? true) && /https?:\/\//i.test(s)) return "URL を含む";
  if ((body.match(JP) ?? []).length / len < (c.minJapaneseRatio ?? 0.3)) return "日本語の字が少ない（文字の羅列など）";
  if (new Set(body).size / len < (c.minUniqueRatio ?? 0.15)) return "同じ字の繰り返し";
  return null;
}
function readSource(s: BulkConfig["voices"][number]) {
  const file = join(ctx.base, s.file);
  const raw = readFileSync(file, "utf8").replace(/^﻿/, "");
  if ((s.format ?? (file.endsWith(".jsonl") ? "jsonl" : "csv")) === "jsonl") {
    const rows = raw.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
    return { rows: rows.map((r) => r), get: (r: Record<string, unknown>, k?: string | number) => (k === undefined ? undefined : r[String(k)]), width: () => true };
  }
  const rows = parseCsv(raw).filter((r) => r.length > 1 || r[0]);
  const header = s.header ?? true;
  const head = header ? rows.shift()! : [];
  const col = (k?: string | number) => (k === undefined ? -1 : typeof k === "number" ? k : head.indexOf(k));
  for (const [name, k] of Object.entries(s.columns)) if (k !== undefined && col(k) < 0) throw new Error(`${s.name}：列「${k}」（${name}）がありません`);
  return { rows, get: (r: string[], k?: string | number) => (col(k) < 0 ? undefined : r[col(k)]), width: (r: string[]) => !header || r.length === head.length };
}
function prepare() {
  const seen = new Set<string>(), stats: Record<string, unknown> = {}, all: Post[] = [];
  const rand = makeRand(ctx.seed);
  for (const s of cfg.voices) {
    const src = readSource(s) as { rows: unknown[]; get: (r: unknown, k?: string | number) => unknown; width: (r: unknown) => boolean };
    const st = { rows: 0, broken: 0, excluded: {} as Record<string, number>, duplicate: 0, kept: 0, sample: 0 };
    const strata = typeof s.sample === "object" ? (s.sample.strata ?? "year") : "none";
    const pool: (Post & { author: string })[] = [];
    src.rows.forEach((r, i) => {
      st.rows++;
      const t = src.get(r, s.columns.text), id = String(src.get(r, s.columns.id) ?? i + 1), date = String(src.get(r, s.columns.date) ?? "");
      const year = (date.match(/(\d{4})/) ?? [])[1] ?? "";
      if (!src.width(r) || typeof t !== "string" || !t.trim() || (strata === "year" && !year)) { st.broken++; return; }
      const text = normalize(t), w = whyExclude(text, cfg.clean ?? {});
      if (w) { st.excluded[w] = (st.excluded[w] ?? 0) + 1; return; }
      const key = text.replace(/\s/g, "");
      if (seen.has(key)) { st.duplicate++; return; }
      seen.add(key);
      pool.push({ sid: "", src: s.name, id, year, text, author: String(src.get(r, s.columns.author) || `anon:${id}`) });
    });
    st.kept = pool.length;
    let picked: typeof pool;
    if (!s.sample || s.sample === "all") picked = pool;
    else {
      const N = s.sample.n, CAP = s.sample.perAuthor ?? Infinity;
      const by: Record<string, typeof pool> = {};
      for (const p of pool) (by[strata === "year" ? p.year : "all"] ??= []).push(p);
      const keys = Object.keys(by).sort(), per: Record<string, number> = {};
      picked = [];
      for (const y of keys) {
        const arr = by[y]!, quota = Math.round((N * arr.length) / pool.length);
        for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [arr[i], arr[j]] = [arr[j]!, arr[i]!]; }
        let n = 0;
        for (const p of arr) {
          if (n >= quota) break;
          if ((per[p.author] ?? 0) >= CAP) continue;
          per[p.author] = (per[p.author] ?? 0) + 1; picked.push(p); n++;
        }
      }
      (st as Record<string, unknown>).byStratum = Object.fromEntries(keys.map((y) => [y, picked.filter((p) => (strata === "year" ? p.year : "all") === y).length]));
    }
    const w = s.pad ?? Math.max(3, String(picked.length).length);
    picked.forEach((p, i) => all.push({ sid: s.prefix + pad(i + 1, w), src: p.src, id: p.id, year: p.year, text: p.text }));
    st.sample = picked.length;
    stats[s.name] = st;
  }
  writeJsonl(P("sample.jsonl"), all);
  writeJson(P("clean-stats.json"), { seed: ctx.seed, sources: stats, total: all.length });
  record(ctx, "prepare", { seed: ctx.seed, total: all.length });
  console.log(JSON.stringify({ sources: stats, total: all.length }, null, 1));
}

// ======================= extract：困りごとの取り出し =======================
const EX = () => P("extract");
function extractPrep() {
  const posts = readJsonl<Post>(P("sample.jsonl")), per = cfg.extract.perFile ?? 50;
  ensureDir(EX());
  writeFileSync(join(EX(), "instructions.md"), extractInstructions(cfg, false));
  let n = 0;
  for (let i = 0; i < posts.length; i += per) writeJsonl(join(EX(), `batch-${pad(++n, 4)}.input.jsonl`), posts.slice(i, i + per).map((p) => ({ sid: p.sid, text: p.text })));
  console.log(`入力 ${n}ファイル（1ファイル ${per}件）と指示を書きました: ${rel(EX())}`);
}
function agentHowTo(dir: string, what: string) {
  const todo = readdirSync(dir).filter((f) => f.endsWith(".input.jsonl")).map((f) => f.replace(".input.jsonl", "")).filter((n) => !existsSync(join(dir, `${n}.answer.json`)));
  console.log(`${what}：答えの無い入力 ${todo.length}ファイル`);
  if (!todo.length) return;
  console.log(`サブエージェントに、1つずつ（または数ファイルずつ）次を頼む：\n  「${rel(join(dir, "instructions.md"))} を読み、${rel(dir)}/<名前>.input.jsonl の声を処理し、答えを ${rel(dir)}/<名前>.answer.json に書く」`);
  console.log(`残り：${todo.slice(0, 10).join(", ")}${todo.length > 10 ? " …" : ""}`);
}
async function extractRun() {
  if (!existsSync(EX())) extractPrep();
  const model = cfg.extract.model ?? "claude-haiku-5-5";
  if ((cfg.extract.backend ?? "agent") === "agent") return agentHowTo(EX(), "抽出");
  const flags = flagsOf(cfg);
  const r = await runBatch({
    inDir: EX(), outDir: EX(), model, instructions: extractInstructions(cfg, true), schema: extractSchema(cfg),
    toAnswer: (x) => x.items.map((a) => ({ ...a, skip: a.skip || null, ...Object.fromEntries(flags.filter((f) => f.type === "text").map((f) => [f.key, a[f.key] || null])) })),
  });
  record(ctx, "extract", { backend: "batch", ...r });
  console.log(JSON.stringify(r, null, 1));
}
function extractCollect() {
  const sample = new Map(readJsonl<Post>(P("sample.jsonl")).map((p) => [p.sid, p]));
  const flags = flagsOf(cfg), units: Unit[] = [], posts: Record<string, unknown>[] = [], problems: string[] = [];
  let copied = 0;
  for (const f of readdirSync(EX()).filter((f) => f.endsWith(".input.jsonl")).sort()) {
    const sids = readJsonl<{ sid: string }>(join(EX(), f)).map((x) => x.sid);
    const af = join(EX(), f.replace(".input.jsonl", ".answer.json"));
    if (!existsSync(af)) { problems.push(`${f}: 答えなし`); continue; }
    let a: Answer[];
    try { a = readJson<Answer[]>(af); } catch { problems.push(`${f}: JSON が読めない`); continue; }
    const by = new Map(a.map((x) => [x.sid, x]));
    for (const sid of sids) {
      const x = by.get(sid), s = sample.get(sid)!;
      if (!x) { problems.push(`${sid}: 答えなし`); continue; }
      const fl = Object.fromEntries(flags.map((g) => [g.key, g.type === "bool" ? (x[g.key] ? 1 : 0) : ((x[g.key] as string) || null)]));
      const us = Array.isArray(x.units) ? x.units.filter((u) => u && typeof u.t === "string" && u.t.trim()) : [];
      posts.push({ sid, src: s.src, year: s.year, skip: x.skip ?? null, n: us.length, ...fl });
      us.forEach((u, i) => {
        if (copies(u.t, s.text)) copied++;
        units.push({ uid: `${sid}-${i + 1}`, sid, src: s.src, year: s.year, t: u.t.trim(), h: (u.h ?? "").trim(), flags: fl });
      });
    }
  }
  writeJsonl(P("units.jsonl"), units);
  writeJson(P("posts.json"), posts, false);
  const target = posts.filter((p) => !p.skip).length;
  const res = {
    posts: posts.length, skipped: posts.length - target, units: units.length, noHyde: units.filter((u) => !u.h).length,
    flags: Object.fromEntries(flags.map((g) => [g.key, posts.filter((p) => !p.skip && p[g.key]).length])),
    copied14: copied, problems: problems.slice(0, 20), problemCount: problems.length,
  };
  record(ctx, "extract-collect", res);
  console.log(JSON.stringify(res, null, 1));
  if (copied) console.log(`原文と14字以上同じ並びの困りごと ${copied}件。ありふれた言い回しか、エージェントに確かめさせる（声の文は表示しない）`);
}

// ======================= items：文書を項目に分ける =======================
function joinLines(ls: string[]) {
  let s = "";
  for (const l of ls.map((x) => x.trim()).filter(Boolean)) s += s && /[\x21-\x7e]$/.test(s) && /^[\x21-\x7e]/.test(l) ? " " + l : l;
  return s.replace(/\s+/g, " ").trim();
}
export function splitDoc(d: Doc, text: string): Item[] {
  const sp = d.split ?? { paragraphs: true as const };
  const lines = text.replace(/[\r\f]/g, "").split("\n").map((l) => l.replace(/^[\s　]+/, ""));
  const items: Item[] = [];
  if ("headings" in sp) {
    const max = sp.maxChars ?? 2400, res = sp.headings.map((h) => new RegExp(h));
    // from に当たる行が複数あるとき（頭の目次など）は、to までがいちばん長いところを本文とみなす
    let s = 0, e = lines.length;
    const end = (st: number) => { if (!sp.to) return lines.length; const k = lines.findIndex((l, i) => i > st && new RegExp(sp.to!).test(l)); return k < 0 ? lines.length : k; };
    if (sp.from) {
      const starts = lines.map((l, i) => (new RegExp(sp.from!).test(l) ? i : -1)).filter((i) => i >= 0);
      if (!starts.length) throw new Error(`${d.key}：from「${sp.from}」が見つかりません`);
      s = starts.reduce((b, i) => (end(i) - i > end(b) - b ? i : b), starts[0]!);
    }
    e = end(s);
    const cnt: number[] = [];
    let cur: { id: string; title: string; parent: string | null; body: string[] } | null = null;
    const flush = () => { if (cur && cur.body.length) { const t = joinLines(cur.body); if (t) items.push({ id: cur.id, doc: d.key, title: cur.title, parent: cur.parent, text: t.slice(0, max) }); } cur = null; };
    for (let i = s; i < e; i++) {
      const l = lines[i]!, lv = res.findIndex((r) => r.test(l));
      if (lv >= 0) {
        flush();
        cnt[lv] = (cnt[lv] ?? 0) + 1; cnt.length = lv + 1;
        for (let k = 0; k < lv; k++) cnt[k] ??= 0;
        cur = { id: `${d.key}-${cnt.join("-")}`, title: l.replace(res[lv]!, "").trim() || l.trim(), parent: lv ? `${d.key}-${cnt.slice(0, lv).join("-")}` : null, body: [] };
      } else if (cur && !/^-?\s*\d+\s*-?$/.test(l)) cur.body.push(l);
    }
    flush();
  } else {
    const max = sp.maxChars ?? 800;
    const paras = text.replace(/[\r\f]/g, "").split(/\n\s*\n/).map((p) => joinLines(p.split("\n"))).filter(Boolean);
    let buf = "";
    const push = () => { if (buf) items.push({ id: `${d.key}-${items.length + 1}`, doc: d.key, title: buf.slice(0, 30), parent: null, text: buf.slice(0, max * 2) }); buf = ""; };
    for (const p of paras) { if (buf && buf.length + p.length > max) push(); buf += (buf ? " " : "") + p; }
    push();
  }
  return items;
}
function items() {
  const all: Item[] = [];
  for (const d of cfg.documents) {
    let its: Item[];
    if (d.items) its = readJson<Omit<Item, "doc">[]>(join(ctx.base, d.items)).map((x) => ({ ...x, doc: d.key, parent: x.parent ?? null }));
    else its = splitDoc(d, readFileSync(join(ctx.base, d.file), "utf8"));
    const lens = its.map((x) => x.text.length).sort((a, b) => a - b);
    console.log(`${d.key}（${d.name}）：${its.length}項目、長さの中央 ${lens[lens.length >> 1] ?? 0}字、最大 ${lens.at(-1) ?? 0}字、60字未満 ${its.filter((x) => x.text.length < 60).map((x) => x.id).join(",") || "なし"}`);
    all.push(...its);
  }
  const dup = all.map((x) => x.id).filter((id, i, a) => a.indexOf(id) !== i);
  if (dup.length) throw new Error(`項目の id が重なっています: ${dup.slice(0, 5).join(",")}`);
  writeJson(P("policy", "items.json"), all);
  record(ctx, "items", { items: all.length, byDoc: Object.fromEntries(cfg.documents.map((d) => [d.key, all.filter((x) => x.doc === d.key).length])) });
  console.log(`計 ${all.length}項目 → ${rel(P("policy", "items.json"))}\n項目の数を、文書の目次と突き合わせる（見出しの取りこぼしは盲点に見える）`);
}

// ======================= rhyde：逆HyDE =======================
const RH = () => P("policy", "rhyde");
function rhydePrep() {
  const its = readJson<Item[]>(P("policy", "items.json"));
  ensureDir(RH());
  writeFileSync(join(RH(), "instructions.md"), rhydeInstructions(cfg, false));
  let n = 0;
  for (let i = 0; i < its.length; i += 50) writeJsonl(join(RH(), `items-${pad(++n, 3)}.input.jsonl`), its.slice(i, i + 50).map((x) => ({ id: x.id, title: x.title, text: x.text.slice(0, 1200) })));
  console.log(`入力 ${n}ファイルと指示を書きました: ${rel(RH())}`);
}
async function rhydeRun() {
  if (!existsSync(RH())) rhydePrep();
  if ((cfg.rhyde?.backend ?? "agent") === "agent") return agentHowTo(RH(), "逆HyDE");
  const r = await runBatch({ inDir: RH(), outDir: RH(), model: cfg.rhyde?.model ?? "claude-haiku-5-5", instructions: rhydeInstructions(cfg, true), schema: rhydeSchema(cfg.rhyde?.n ?? 4), toAnswer: (x) => x.items, maxTokens: 16000 });
  record(ctx, "rhyde", { backend: "batch", ...r });
  console.log(JSON.stringify(r, null, 1));
}
function rhydeCollect() {
  const its = readJson<Item[]>(P("policy", "items.json")), got = new Map<string, { id: string; direct: boolean; v: string[] }>();
  for (const f of readdirSync(RH()).filter((f) => f.endsWith(".answer.json"))) for (const x of readJson<{ id: string; direct: boolean; v: string[] }[]>(join(RH(), f))) got.set(x.id, x);
  const miss = its.filter((x) => !got.get(x.id)?.v?.length).map((x) => x.id);
  writeJson(P("policy", "rhyde.json"), its.filter((x) => got.has(x.id)).map((x) => got.get(x.id)));
  record(ctx, "rhyde-collect", { items: its.length, missing: miss.length });
  console.log(`逆HyDE：${got.size}/${its.length}項目${miss.length ? `、無いもの ${miss.slice(0, 10).join(",")}` : ""}`);
}

// ======================= embed：埋め込み（手元） =======================
async function embed() {
  const E = ensureDir(P("emb"));
  const units = readJsonl<Unit>(P("units.jsonl")), its = readJson<Item[]>(P("policy", "items.json"));
  const rh = existsSync(P("policy", "rhyde.json")) ? readJson<{ id: string; v: string[] }[]>(P("policy", "rhyde.json")) : [];
  const sets: Record<string, { key: string; text: string }[]> = {
    "units-t": units.map((u) => ({ key: u.uid, text: u.t })),
    "units-h": units.filter((u) => u.h).map((u) => ({ key: u.uid, text: u.h })),
    items: its.map((x) => ({ key: x.id, text: `${x.title}。${x.text}` })),
    rhyde: rh.flatMap((x) => x.v.map((v, k) => ({ key: `${x.id}#${k}`, text: v }))),
  };
  const only = opt.only?.split(",");
  const e = cfg.embedding ?? {};
  const emb = new Embedder({ embedding: { model: e.model ?? "Xenova/bge-m3", dtype: e.dtype ?? "q8", e5Prefix: false, pooling: e.pooling ?? "cls" } } as never);
  for (const [name, rows] of Object.entries(sets)) {
    if (only && !only.includes(name)) continue;
    if (!rows.length) { console.log(`${name}：0件（飛ばす）`); continue; }
    const out = join(E, name), part = out + ".part.jsonl";
    writeJsonl(out + ".jsonl", rows);
    const done = new Map<string, number[]>();
    if (existsSync(part)) for (const l of readFileSync(part, "utf8").split("\n")) if (l) { const o = JSON.parse(l); done.set(o.k, o.v); }
    const todo = rows.filter((r) => !done.has(r.key)), t0 = Date.now();
    for (let i = 0; i < todo.length; i += 64) {
      const chunk = todo.slice(i, i + 64);
      const vs = await emb.embed(chunk.map((r) => r.text), name.startsWith("items") ? "program" : name === "units-h" ? "hyde" : "voice", name);
      const lines = chunk.map((r, j) => JSON.stringify({ k: r.key, v: Array.from(vs[j]!).map((x) => Math.round(x * 1e6) / 1e6) }));
      writeFileSync(part, lines.join("\n") + "\n", { flag: "a" });
      chunk.forEach((r, j) => done.set(r.key, Array.from(vs[j]!)));
      console.error(`${name} ${i + chunk.length}/${todo.length}  ${((i + chunk.length) / ((Date.now() - t0) / 1000)).toFixed(1)}件/秒`);
    }
    const dim = done.get(rows[0]!.key)!.length, buf = new Float32Array(rows.length * dim);
    rows.forEach((r, i) => buf.set(done.get(r.key)!, i * dim));
    writeFileSync(out + ".f32", Buffer.from(buf.buffer));
    writeJson(out + ".keys.json", { dim, keys: rows.map((r) => r.key) }, false);
    console.log(`${name}：${rows.length}件、${dim}次元`);
  }
  record(ctx, "embed", { model: e.model ?? "Xenova/bge-m3", dtype: e.dtype ?? "q8", sets: Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.length])) });
}

// ======================= cluster：クラスタと3つの道の候補 =======================
function cluster() {
  const K = cfg.cluster?.k ?? 50, TOP = cfg.cluster?.top ?? 5, RRF = cfg.cluster?.rrf ?? 60;
  const units = readJsonl<Unit>(P("units.jsonl")), its = readJson<Item[]>(P("policy", "items.json")), flags = flagsOf(cfg);
  const T = loadVecs(P("emb", "units-t")), H = loadVecs(P("emb", "units-h")), I = loadVecs(P("emb", "items"));
  const R = existsSync(P("emb", "rhyde.keys.json")) ? loadVecs(P("emb", "rhyde")) : null;
  const rBy = new Map<string, Float32Array[]>();
  if (R) R.keys.forEach((k, i) => { const id = k.split("#")[0]!; (rBy.get(id) ?? rBy.set(id, []).get(id)!).push(R.at(i)); });
  const iv = its.map((x) => I.get(x.id)!);
  // 困りごとごとに、項目の3つの点数と、順位を合わせた候補（RRF）
  const cand: Record<string, { direct: string[]; hyde: string[]; rhyde: string[]; fused: string[] }> = {};
  for (const u of units) {
    const t = T.get(u.uid)!, h = H.get(u.uid);
    const sc = its.map((x, j) => {
      const rv = rBy.get(x.id) ?? [];
      return { id: x.id, d: dot(t, iv[j]!), hy: h ? dot(h, iv[j]!) : -1, r: rv.length ? Math.max(...rv.map((v) => dot(t, v))) : -1 };
    });
    const rank = (k: "d" | "hy" | "r") => [...sc].sort((a, b) => b[k] - a[k]).map((x) => x.id);
    const rd = rank("d"), rh = rank("hy"), rr = rank("r");
    const p = (a: string[]) => new Map(a.map((id, i) => [id, i + 1]));
    const pd = p(rd), ph = p(rh), pr = p(rr);
    const fused = its.map((x) => ({ id: x.id, s: 1 / (RRF + pd.get(x.id)!) + 1 / (RRF + ph.get(x.id)!) + 1 / (RRF + pr.get(x.id)!) })).sort((a, b) => b.s - a.s);
    cand[u.uid] = { direct: rd.slice(0, TOP), hyde: rh.slice(0, TOP), rhyde: R ? rr.slice(0, TOP) : [], fused: fused.slice(0, 10).map((x) => x.id) };
  }
  const rand = makeRand(ctx.seed);
  const X = units.map((u) => T.get(u.uid)!);
  const { asg, C } = kmeans(X, K, rand);
  const groups: number[][] = Array.from({ length: K }, () => []);
  units.forEach((_, i) => groups[asg[i]!]!.push(i));
  const order = groups.map((g, c) => ({ g, c })).filter((x) => x.g.length).sort((a, b) => b.g.length - a.g.length);
  const PK = ensureDir(P("cluster-packets")), ucl: Record<string, string> = {};
  const title = new Map(its.map((x) => [x.id, x.title]));
  const clusters = order.map(({ g, c }, idx) => {
    const id = "c" + pad(idx + 1, 2), us = g.map((i) => units[i]!);
    const byCent = [...g].sort((a, b) => dot(X[b]!, C[c]!) - dot(X[a]!, C[c]!));
    const vote: Record<string, number> = {};
    for (const i of g) cand[units[i]!.uid]!.fused.slice(0, 5).forEach((x, r) => (vote[x] = (vote[x] ?? 0) + 1 / (r + 1)));
    const topItems = Object.entries(vote).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([x, s]) => ({ id: x, s: +(s / g.length).toFixed(3) }));
    for (const i of g) ucl[units[i]!.uid] = id;
    const posts = new Set(us.map((u) => u.sid));
    const rep = byCent.slice(0, 15).map((i) => units[i]!.t);
    const rnd: string[] = []; for (let k = 0; k < Math.min(15, g.length); k++) rnd.push(units[g[Math.floor(rand() * g.length)]!]!.t);
    const fl = Object.fromEntries(flags.map((f) => [f.key, +(us.filter((u) => u.flags[f.key]).length / g.length).toFixed(3)]));
    const pk = [`# クラスタ ${id}（困りごと ${g.length}件、声 ${posts.size}件）`, "", "## 中心に近い困りごと（言い換えた文）", ...rep.map((t) => "- " + t), "", "## 無作為に選んだ困りごと", ...[...new Set(rnd)].map((t) => "- " + t)];
    for (const f of flags) {
      pk.push("", `## ${f.label}（このクラスタでの割合 ${(fl[f.key]! * 100).toFixed(0)}%）`);
      if (f.type === "text") pk.push(...[...new Set(us.map((u) => u.flags[f.key]).filter(Boolean) as string[])].slice(0, 10).map((t) => "- " + t));
    }
    pk.push("", "## 検索（素の検索・HyDE・逆HyDE の合成）で上位に来た項目（参考。正しいとは限らない）", ...topItems.map((x) => `- ${x.id}（${title.get(x.id)}）`));
    writeFileSync(join(PK, id + ".md"), pk.join("\n") + "\n");
    const bySrc: Record<string, number> = {}; for (const u of us) bySrc[u.src] = (bySrc[u.src] ?? 0) + 1;
    return { id, n: g.length, posts: posts.size, bySrc, flags: fl, topItems };
  });
  writeJson(P("clusters.json"), clusters);
  writeJson(P("unit-cand.json"), cand, false);
  writeJson(P("unit-cluster.json"), ucl, false);
  record(ctx, "cluster", { k: K, seed: ctx.seed, top: TOP, rrf: RRF, units: units.length, clusters: clusters.length, rhyde: !!R });
  const ns = clusters.map((c) => c.n);
  console.log(`${clusters.length}クラスタ（困りごと ${units.length}件）。大きさ 最大 ${ns[0]}、中央 ${ns[ns.length >> 1]}、最小 ${ns.at(-1)}。資料 → ${rel(PK)}`);
}

// ======================= rag：クラスタごとの Agentic RAG =======================
function ragPrep() {
  const RG = ensureDir(P("rag"));
  const md = ragInstructions(cfg, {
    items: P("policy", "items.json"), packets: join(P("cluster-packets"), "cXX.md"), answers: join(RG, "cXX.answer.json"),
    texts: cfg.documents.map((d) => join(ctx.base, d.file)),
  });
  writeFileSync(join(RG, "instructions.md"), md);
  const cl = readJson<{ id: string }[]>(P("clusters.json"));
  const todo = cl.filter((c) => !existsSync(join(RG, c.id + ".answer.json"))).map((c) => c.id);
  console.log(`指示を書きました: ${rel(join(RG, "instructions.md"))}\n答えの無いクラスタ ${todo.length}/${cl.length}：${todo.join(", ")}`);
  if (todo.length) console.log(`1つのクラスタを1つのサブエージェントに頼む（強いモデル）：\n  「${rel(join(RG, "instructions.md"))} を読み、クラスタ cXX を判定して ${rel(RG)}/cXX.answer.json に書く」\n終わったら rag check で検める`);
}
function ragCheck() {
  const cl = readJson<{ id: string }[]>(P("clusters.json")), ids = new Set(readJson<Item[]>(P("policy", "items.json")).map((x) => x.id));
  const errs: string[] = []; let ok = 0;
  for (const c of cl) {
    const f = P("rag", c.id + ".answer.json");
    if (!existsSync(f)) { errs.push(`${c.id}: 答えなし`); continue; }
    let a: { id?: string; label?: string; summary?: string; docs?: Record<string, { status?: string; items?: string[] }> };
    try { a = readJson(f); } catch { errs.push(`${c.id}: JSON が読めない`); continue; }
    const e0 = errs.length;
    if (a.id !== c.id) errs.push(`${c.id}: id が違う（${a.id}）`);
    if (!a.label || !a.summary) errs.push(`${c.id}: label か summary が無い`);
    for (const d of cfg.documents) {
      const x = a.docs?.[d.key];
      if (!x) { errs.push(`${c.id}: ${d.key} の判定が無い`); continue; }
      if (!["あり", "一部", "なし"].includes(x.status ?? "")) errs.push(`${c.id}: ${d.key} の status が「${x.status}」`);
      for (const it of x.items ?? []) if (!ids.has(it)) errs.push(`${c.id}: ${d.key} の項目 ${it} は items.json に無い`);
      if (x.status !== "なし" && !x.items?.length) errs.push(`${c.id}: ${d.key} が「${x.status}」なのに根拠の項目が無い`);
    }
    if (errs.length === e0) ok++;
  }
  console.log(`検めたクラスタ ${cl.length}、問題なし ${ok}`);
  for (const e of errs.slice(0, 40)) console.log("  " + e);
  if (errs.length > 40) console.log(`  …ほか ${errs.length - 40}件`);
  if (errs.length) process.exitCode = 1;
}

// ======================= compare：2つの抽出の一致 =======================
function compare(dirA: string, dirB: string) {
  const read = (dir: string) => { const m = new Map<string, Answer>(); for (const f of readdirSync(dir).filter((f) => f.endsWith(".answer.json"))) for (const x of readJson<Answer[]>(join(dir, f))) m.set(x.sid, x); return m; };
  const a = read(dirA), b = read(dirB), both = [...a.keys()].filter((k) => b.has(k));
  const kappa = (pairs: [boolean, boolean][]) => {
    const n = pairs.length; if (!n) return null;
    const po = pairs.filter(([x, y]) => x === y).length / n, px = pairs.filter(([x]) => x).length / n, py = pairs.filter(([, y]) => y).length / n;
    const pe = px * py + (1 - px) * (1 - py);
    return { n, agree: +po.toFixed(3), kappa: pe === 1 ? 1 : +((po - pe) / (1 - pe)).toFixed(3), A: +px.toFixed(3), B: +py.toFixed(3) };
  };
  const tgt = both.filter((s) => !a.get(s)!.skip && !b.get(s)!.skip);
  const res: Record<string, unknown> = { posts: both.length, skip: kappa(both.map((s) => [!!a.get(s)!.skip, !!b.get(s)!.skip])) };
  for (const f of flagsOf(cfg)) res[f.key] = kappa(tgt.map((s) => [!!a.get(s)![f.key], !!b.get(s)![f.key]]));
  const upp = (m: Map<string, Answer>) => +(both.reduce((s, k) => s + (m.get(k)!.units?.length ?? 0), 0) / both.length).toFixed(3);
  res.unitsPerPost = { A: upp(a), B: upp(b) };
  console.log(JSON.stringify(res, null, 1));
  console.log("κ の目安を先に利用者と決めておく（例：主な旗で 0.7 以上）。低ければ、指示の判定の基準を書き足してやり直す");
}

// ======================= status =======================
function status() {
  const has = (...p: string[]) => existsSync(P(...p));
  const cnt = (dir: string, suf: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(suf)).length : 0);
  const rows: [string, string][] = [
    ["prepare", has("sample.jsonl") ? `${readJsonl(P("sample.jsonl")).length}件` : "まだ"],
    ["extract", has("extract") ? `答え ${cnt(EX(), ".answer.json")}/${cnt(EX(), ".input.jsonl")}${has("units.jsonl") ? "、collect 済み" : ""}` : "まだ"],
    ["items", has("policy", "items.json") ? `${readJson<unknown[]>(P("policy", "items.json")).length}項目` : "まだ"],
    ["rhyde", has("policy", "rhyde") ? `答え ${cnt(RH(), ".answer.json")}/${cnt(RH(), ".input.jsonl")}${has("policy", "rhyde.json") ? "、collect 済み" : ""}` : "まだ"],
    ["embed", ["units-t", "units-h", "items", "rhyde"].map((n) => `${n}${has("emb", n + ".f32") ? "○" : "×"}`).join(" ")],
    ["cluster", has("clusters.json") ? `${readJson<unknown[]>(P("clusters.json")).length}クラスタ` : "まだ"],
    ["rag", has("rag") ? `答え ${cnt(P("rag"), ".answer.json")}` : "まだ"],
    ["report", has("report.md") ? "済み" : "まだ"],
  ];
  console.log(`設定 ${rel(ctx.cfgFile)}　途中の結果 ${rel(run)}`);
  for (const [k, v] of rows) console.log(`  ${k.padEnd(8)} ${v}`);
}

// ======================= 振り分け =======================
const pick = (m: Record<string, () => unknown>) => () => (m[sub ?? ""] ?? usage)();
const steps: Record<string, () => unknown> = {
  status, prepare, items, embed, cluster,
  extract: pick({ prep: extractPrep, run: extractRun, collect: extractCollect }),
  rhyde: pick({ prep: rhydePrep, run: rhydeRun, collect: rhydeCollect }),
  rag: pick({ prep: ragPrep, check: ragCheck }),
  report: () => (sub === "html" ? htmlFromMd(ctx, rest[0] ?? P("report.md")) : buildReport(ctx)),
  compare: () => (sub && rest[0] ? compare(sub, rest[0]) : usage()),
};
function usage() { console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).slice(0, 16).map((l) => l.slice(3)).join("\n")); process.exitCode = 1; }
await (steps[step ?? ""] ?? usage)();
