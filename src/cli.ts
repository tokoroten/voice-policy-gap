#!/usr/bin/env -S npx tsx
// 測定の道具の CLI（design.md 7章）。利用者の入口はエージェント（一番上の AGENTS.md から agent/AGENTS.md）で、エージェントがこの道具を回す。制度の取り込み・索引・照合・レポートに使う。
//
//   vpg index   --programs data/programs --out data/work/index
//   vpg eval    --index data/work/index
//   vpg analyze --index data/work/index --voices voices.jsonl --out data/local/runs/x --sensitivity public --no-publish
//   vpg summary --run data/local/runs/x
//   vpg report  --run data/local/runs/x
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { summarize, printSummary } from "./aggregate.ts";
import { analyze } from "./analyze.ts";
import { loadConfig, type Config } from "./config.ts";
import { Embedder } from "./embed.ts";
import { evaluate, printEval } from "./evaluate.ts";
import { loadPrograms, loadVoices } from "./ingest.ts";
import { Llm, LlmCache } from "./llm.ts";
import { chunkPrograms, chunkReverseHyde } from "./chunk.ts";
import { buildIndex, loadIndex, type ChunkExtras } from "./programIndex.ts";
import { reverseHyde } from "./reverseHyde.ts";
import { renderReport } from "./report.ts";
import { buildRunRecord, type RunRecord } from "./runRecord.ts";
import type { HydeDoc } from "./hyde.ts";
import type { ProgramChunk, Sensitivity, VoiceResult, VoiceUnit } from "./types.ts";
import { AgentPending, log, readJson, writeJson } from "./util.ts";
import { DEFAULT_QUEUE, queueStatus } from "./agentQueue.ts";
import { assertPrivateOut, isUnderRepo } from "./privateOut.ts";
import { findLeaks, findWindowLeaks, hasToken, runVoiceTexts } from "./reportGuard.ts";

const USAGE = `使い方:
  vpg index   --programs <ファイルかフォルダ> --out <索引のフォルダ>
  vpg eval    --index <索引のフォルダ> [--out <結果の JSON>]
  vpg analyze --index <索引のフォルダ> --voices <声のファイル> --out <出力のフォルダ>
              --sensitivity public|confidential [--publish | --no-publish] [--license <文字列>] [--overwrite（終わった実行の結果を作り直すときだけ）]
              [--id-col id] [--text-col text] [--topic-col topic] [--encoding utf-8|shift_jis]
              [--limit N] [--search-only] [--split | --no-split]
              [--units <固定した困りごと.json>] [--hyde <固定した HyDE.json>]（再現性のため。freeze-units.ts・freeze-hyde.ts が作る）
              [--rep <名前>]（同じ入力で判定を繰り返すとき、回ごとに変える。判定のキャッシュを回ごとに分ける。例：--rep 2）
  vpg agent-status [--agent-queue data/local/agent-queue] [--batch-size N]（提供者が agent のとき、答えを待っている依頼。--batch-size でサブエージェントに渡す組を <置き場所>/work/batch-*.txt に書く）
  vpg summary --run <analyze の出力フォルダ>
  vpg report  --run <analyze の出力フォルダ> [--index <索引のフォルダ（既定は run.json の索引）>] [--out <HTML（既定は <run>/report.html）>] [--aggregate-only（集計だけ。agent/voice_result/ に書くときは必ずこの形）] [--min-count 3（集計だけの形で、件数がこれ未満の行を伏せる）]
共通: [--agent-queue <依頼の置き場所（既定 data/local/agent-queue）>] [--agent-model <答えたエージェントとモデル。run.json に残す。例 "claude-code 2.1 / claude-opus-5-5">]
      [--batch（Message Batches API で送る。料金が半分、結果は数分〜最大24時間）] [--config vpg.config.json] [--hyde-mode single|types|types+assume] [--hyde-count 5] [--hyde-combine max|mean] [--cache-shared data/work/cache] [--cache-private data/local/cache]`;

const { positionals, values: a } = parseArgs({
  allowPositionals: true,
  options: {
    // 既定は勧める設定（判定 v9、bge-m3）。試作の初めの設定は config/legacy/vpg.v0.config.json（比べるときだけ使う）
    config: { type: "string", default: "vpg.config.json" },
    // analyze：判定を繰り返す回の名前。判定のキャッシュのキーに入れ、回ごとに LLM を呼び直す（揺れを測るため）
    rep: { type: "string" },
    // 提供者が agent のとき：依頼の置き場所と、答えたエージェント（run.json に残す）
    "agent-queue": { type: "string", default: DEFAULT_QUEUE },
    "agent-model": { type: "string" },
    "batch-size": { type: "string" },
    // report：ページの上に出す注意（試運転、未検証のページの数など）
    banner: { type: "string" },
    "cache-shared": { type: "string", default: "data/work/cache" },
    "cache-private": { type: "string", default: "data/local/cache" },
    programs: { type: "string" },
    // index：支援の単位を LLM で分けず、このファイル（制度の id → 単位。agent/tools/wiki-to-programs.ts が作る）を使う
    chunks: { type: "string" },
    // analyze：固定した困りごと（freeze-units.ts が作る）を使い、分割をやり直さない
    units: { type: "string" },
    // analyze：固定した HyDE（freeze-hyde.ts が作る）を使い、作り直さない
    hyde: { type: "string" },
    index: { type: "string" },
    voices: { type: "string" },
    out: { type: "string" },
    run: { type: "string" },
    sensitivity: { type: "string" },
    publish: { type: "boolean" },
    "no-publish": { type: "boolean" },
    overwrite: { type: "boolean" },
    license: { type: "string" },
    "id-col": { type: "string" },
    "text-col": { type: "string" },
    "topic-col": { type: "string" },
    encoding: { type: "string" },
    limit: { type: "string" },
    "search-only": { type: "boolean" },
    split: { type: "boolean" },
    "hyde-mode": { type: "string" },
    batch: { type: "boolean" },
    "hyde-count": { type: "string" },
    "hyde-combine": { type: "string" },
    "no-split": { type: "boolean" },
    help: { type: "boolean", short: "h" },
    "aggregate-only": { type: "boolean" },
    "min-count": { type: "string" },
  },
});

/** 制度データのフォルダ（<out>/programs）の隣にある、元にした Wiki の版。古い名前 WIKI.json は、制度の配列（programs/wiki.json と大文字・小文字だけ違う）でないときだけ読む */
function findWikiSource(programs: string): string | undefined {
  const up = dirname(resolve(programs));
  for (const d of [up, resolve(programs)]) {
    if (existsSync(join(d, "wiki-source.json"))) return join(d, "wiki-source.json");
    const old = join(d, "WIKI.json");
    if (existsSync(old)) { try { const j = JSON.parse(readFileSync(old, "utf-8")) as unknown; if (j && !Array.isArray(j) && typeof (j as { wiki?: unknown }).wiki === "string") return old; } catch { /* 読めなければ使わない */ } }
  }
  return undefined;
}

function need(name: keyof typeof a): string {
  const v = a[name];
  if (typeof v !== "string" || !v) throw new Error(`--${name} が要ります\n\n${USAGE}`);
  return v;
}

async function main() {
  const cmd = positionals[0];
  if (!cmd || a.help) return console.log(USAGE);
  if (cmd === "agent-status") {
    const st = queueStatus(a["agent-queue"]!);
    console.log(`依頼の置き場所: ${a["agent-queue"]}`);
    for (const [s, n] of Object.entries(st.byStage)) console.log(`  ${s.padEnd(12)} 答え待ち ${n.pending}  答え済み ${n.answered}${n.rejected ? `（うち形が違って答え直し ${n.rejected}）` : ""}`);
    const waiting = st.rows.filter((r) => !r.answered || r.rejected);
    if (waiting.length) {
      console.log(`
答えを待っている依頼 ${waiting.length}件（固定の前置き: ${[...new Set(waiting.map((r) => r.system).filter(Boolean))].join(", ") || "なし"}）`);
      for (const r of waiting.slice(0, 50)) console.log(`  ${r.file}${r.rejected ? "（形が違った。依頼の rejected を見る）" : ""}`);
      if (waiting.length > 50) console.log(`  … ほか ${waiting.length - 50}件`);
      console.log(`
答え方は ${join(a["agent-queue"]!, "README.md")}`);
    } else console.log("答えを待っている依頼はありません。止まったコマンドを回し直してください");
    // サブエージェントに渡す組：工程ごとに、答え待ちの依頼を --batch-size 件ずつ。1行に1つの依頼のファイル（置き場所からの相対）
    if (a["batch-size"] && waiting.length) {
      const n = Math.max(1, Number(a["batch-size"]));
      const work = join(a["agent-queue"]!, "work");
      mkdirSync(work, { recursive: true });
      // 前の工程の組を消す（残ると、答え済みの組を渡してしまう）
      for (const f of readdirSync(work)) if (/^batch-\d+\.txt$/.test(f)) rmSync(join(work, f));
      let b = 0;
      for (const stage of [...new Set(waiting.map((r) => r.stage))]) {
        const rs = waiting.filter((r) => r.stage === stage);
        for (let i = 0; i < rs.length; i += n) writeFileSync(join(work, `batch-${String(++b).padStart(2, "0")}.txt`), [`# ${stage}（${Math.min(n, rs.length - i)}件）`, ...rs.slice(i, i + n).map((r) => join(a["agent-queue"]!, r.file).replace(/\\/g, "/"))].join("\n") + "\n", "utf-8");
      }
      console.log(`\nサブエージェントに渡す組 ${b}個を書きました: ${work}/batch-*.txt（1つの組を1つのサブエージェントに渡す。先頭の # の行は見出し、あとは依頼のファイルの場所）`);
    }
    return;
  }
  if (cmd === "summary") {
    const dir = need("run");
    console.log(printSummary(readJson(join(dir, "summary.json"))));
    return;
  }
  if (cmd === "report") {
    // LLM は使わない。結果と索引から、集計をやり直してページにする
    const dir = need("run");
    const run = existsSync(join(dir, "run.json")) ? readJson<Partial<RunRecord>>(join(dir, "run.json")) : undefined;
    const indexDir = a.index ?? run?.index?.dir;
    if (!indexDir) throw new Error("索引のフォルダが分かりません。--index で指定してください");
    const ix = loadIndex(indexDir);
    const out = a.out ?? join(dir, "report.html");
    assertPrivateOut(out, "--out（レポートの置き場所）", "--out agent/voice_result/report-<名前>.html", ["data/local", "agent/voice_result"]);
    // 利用者に渡す場所（agent/voice_result/）には、集計だけの形しか書かない（困りごとごとの言い換えと理由を載せない）
    const toResult = isUnderRepo(out, "agent/voice_result");
    if (toResult && !a["aggregate-only"]) log("注意: agent/voice_result/ に書くので、集計だけの形にします（困りごとごとの根拠つきの版は、--out を data/local/ の下にして作る）");
    const aggregateOnly = toResult || !!a["aggregate-only"];
    const results = readJson<VoiceResult[]>(join(dir, "results.json"));
    // 集計だけの版の題名は、実行の名前（声のファイルの名前は、相談者や施設の名前を含みうるので使わない）
    const { html, summary } = renderReport(results, ix, run, { aggregateOnly, banner: a.banner, minCount: a["min-count"] ? Number(a["min-count"]) : undefined, title: basename(resolve(dir)).replace(/-r[0-9]+$/, "") });
    // 利用者に渡す場所に書く前に、声の原文と id が入っていないかを確かめる（通らなければ書かない）
    if (toResult) {
      const found = findLeaks(html, results);
      // 元の声と困りごとの文の一部（20字の連なり）も照らす
      const partial = findWindowLeaks(html, runVoiceTexts(dir, results).texts).filter((id) => !found.leaks.includes(id));
      // 声のファイルの名前（短すぎる名前は、ほかの文と偶然重なるので見ない）
      const name = run?.voices?.name && run.voices.name.length >= 4 && hasToken(html, run.voices.name) ? run.voices.name : undefined;
      if (found.leaks.length || partial.length || found.ids.length || name)
        throw new Error(`レポートに、声の原文 ${found.leaks.length + partial.length}件、困りごと・声の id ${found.ids.length}件${name ? "、声のファイルの名前" : ""}が入っていたので、${out} には書きませんでした（--banner などに声の文や id を書いていないか確かめる）`);
    }
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(out, html, "utf-8");
    log(`レポートを書き出しました: ${out}（結果 ${summary.total}件、要件の壁 ${summary.requirementWalls.length}制度${aggregateOnly ? "。集計だけの版" : run?.voices && !run.voices.publishable ? "。根拠つきの版で、公開できないデータから作ったので、配布しないでください" : ""}）`);
    return;
  }

  // .env があれば読む（ANTHROPIC_API_KEY。CLAUDE_API_KEY という名前でもよい）
  if (existsSync(".env")) process.loadEnvFile(".env");
  if (!process.env.ANTHROPIC_API_KEY && process.env.CLAUDE_API_KEY) process.env.ANTHROPIC_API_KEY = process.env.CLAUDE_API_KEY;
  const config = loadConfig(resolve(a.config!));
  if (a["hyde-mode"]) config.hyde.mode = a["hyde-mode"] as Config["hyde"]["mode"];
  if (a["hyde-count"]) config.hyde.count = Number(a["hyde-count"]);
  if (a["hyde-combine"]) config.hyde.combine = a["hyde-combine"] as Config["hyde"]["combine"];
  if (!["single", "types", "types+assume"].includes(config.hyde.mode)) throw new Error("--hyde-mode は single / types / types+assume です");
  // 声の入る置き場所（依頼の置き場所、非公開のキャッシュ）を、書き始める前に確かめる
  assertPrivateOut(a["cache-private"]!, "--cache-private（声の入るキャッシュ）", "--cache-private data/local/cache");
  assertPrivateOut(a["agent-queue"]!, "--agent-queue（エージェントへの依頼の置き場所）", "--agent-queue data/local/agent-queue");
  const cache = new LlmCache({ shared: a["cache-shared"]!, private: a["cache-private"]! });
  // --batch：Message Batches API で送る（料金が半分。工程ごとに呼び出しをためて、まとめて送る）
  if (a.batch) config.llm.concurrency = 1_000_000;
  const llm = new Llm(config, cache, { batch: !!a.batch, rep: a.rep, agentQueue: a["agent-queue"] });
  const usesAgent = Object.values(config.llm).some((v) => v && typeof v === "object" && "provider" in v && config.llm.providers[(v as { provider: string }).provider]?.type === "agent");
  if (usesAgent && !a["agent-model"]) log("注意: 提供者が agent の工程があります。答えたエージェントとモデルを --agent-model で渡すと、run.json に残ります（再現性のため）");
  const embedder = new Embedder(config);
  const done = () => {
    cache.flush();
    log(`LLM の呼び出し: ${llm.calls}回（キャッシュに無かった分だけ）。トークン 入力 ${llm.usage.input.toLocaleString()} / 出力 ${llm.usage.output.toLocaleString()}（思考を含む） / キャッシュ書き込み ${llm.usage.cacheWrite.toLocaleString()} / キャッシュ読み込み ${llm.usage.cacheRead.toLocaleString()}${a.batch ? "（バッチ）" : ""}`);
    if (llm.calls) log(`費用の見積もり: ${llm.costUsd.toFixed(3)} USD${[...llm.byStage.values()].some((s) => s.longCalls) ? "（単価が上がる大きさのプロンプトの呼び出しがありました）" : ""}`);
  };
  try {
    if (cmd === "index") {
      const programs = loadPrograms(need("programs"));
      log(`制度 ${programs.length}件 → 逆HyDE（答えやキャッシュがあるものは、それを使う。エージェントへの依頼は、制度ごと → ペルソナ → 単位ごとの順に、回し直すたびに次が出る）`);
      const synthetic = await reverseHyde(programs, config, llm);
      cache.flush();
      const refused = Object.values(synthetic).filter((s) => s.refused.length);
      if (refused.length) log(`逆HyDE を拒否された制度: ${refused.map((s) => s.programId).join(", ")}`);
      // 制度のチャンキング（index.chunk）：支援の単位に分け、文脈を足し、単位ごとに逆HyDE の声を作る
      let extras: ChunkExtras | undefined;
      const ic = config.index ?? {};
      if (ic.chunk) {
        const ch = a.chunks
          ? { chunks: readJson<Record<string, ProgramChunk[]>>(a.chunks), quoteRejected: 0, unitDropped: 0, refused: [] as string[] }
          : (log(`制度のチャンキング`), await chunkPrograms(programs, config, llm));
        if (a.chunks) log(`支援の単位を ${a.chunks} から読みました（LLM のチャンキングはしない）`);
        const n = Object.values(ch.chunks).reduce((s, c) => s + c.length, 0);
        log(`  単位 ${n}件（制度 ${Object.keys(ch.chunks).length}件）。原文に無い引用を捨てた ${ch.quoteRejected}件、引用が無くなった単位 ${ch.unitDropped}件、拒否 ${ch.refused.length}件`);
        let voices: Record<string, string[]> = {};
        if ((ic.chunkVoices ?? 0) > 0) {
          const rv = await chunkReverseHyde(programs, ch.chunks, ic.chunkVoices!, config, llm);
          voices = rv.voices;
          if (rv.refused.length) log(`  単位ごとの逆HyDE を拒否された単位: ${rv.refused.join(", ")}`);
        }
        cache.flush();
        extras = { chunks: ch.chunks, voices, fullText: !!ic.fullText };
      } else if (ic.fullText) extras = { chunks: {}, voices: {}, fullText: true };
      const ix = await buildIndex(need("out"), programs, synthetic, config, embedder, extras);
      // Wiki から作った制度データなら、Wiki の版（wiki-to-programs.ts の wiki-source.json）を索引に写す。run.json に版が残る
      const wikiJson = findWikiSource(need("programs"));
      if (wikiJson) { copyFileSync(wikiJson, join(ix.dir, "wiki-source.json")); log(`Wiki の版を索引に記録しました: ${wikiJson}`); }
      // 逆HyDE などをエージェントが答えたときは、誰が答えたかを索引に残す
      if (usesAgent) writeJson(join(ix.dir, "AGENT.json"), { model: a["agent-model"] ?? null, queue: a["agent-queue"], answers: llm.agentAnswers, createdAt: new Date().toISOString() });
      else log("注意: 制度データに Wiki の版（wiki-source.json）がありません。Wiki から作るときは agent/tools/wiki-to-programs.ts の出力を使ってください");
      log(`索引を保存しました: ${ix.dir}（文書 ${ix.meta.docs.length}件、${ix.meta.dim}次元）`);
    } else if (cmd === "eval") {
      const ix = loadIndex(need("index"));
      const e = await evaluate(ix, config, llm, embedder);
      writeJson(a.out ?? join(ix.dir, "eval.json"), e);
      console.log(printEval(e));
    } else if (cmd === "analyze") {
      const ix = loadIndex(need("index"));
      const sensitivity = need("sensitivity") as Sensitivity;
      if (sensitivity !== "public" && sensitivity !== "confidential") throw new Error("--sensitivity は public か confidential です");
      if (a.publish === a["no-publish"]) throw new Error("声やその加工物を公開してよいかを --publish か --no-publish で指定してください");
      const set = loadVoices(need("voices"), {
        sensitivity,
        publishable: !!a.publish,
        license: a.license,
        encoding: a.encoding,
        columns: { id: a["id-col"], text: a["text-col"], topic: a["topic-col"] },
      });
      if (a.limit) set.voices = set.voices.slice(0, Number(a.limit));
      const out = need("out");
      assertPrivateOut(out, "--out（測定の結果の置き場所）", "--out data/local/runs/<名前>");
      // 終わった実行の結果を、うっかり上書きしない（同じ名前で測り直すと、前の結果と比べられなくなる）
      if (existsSync(join(out, "results.json"))) {
        if (!a.overwrite) throw new Error(`${out} には、終わった実行の結果があります。新しい名前（例 ${out.replace(/[\\/]+$/, "")}-2）にしてください。作り直すと決めたときだけ --overwrite を付けます`);
        log(`上書きします: ${out}`);
      }
      const results: VoiceResult[] = await analyze(set, ix, config, llm, embedder, { searchOnly: a["search-only"], split: a.split ? true : a["no-split"] ? false : undefined, units: a.units ? readJson<VoiceUnit[]>(a.units) : undefined, hyde: a.hyde ? readJson<Record<string, HydeDoc[] | null>>(a.hyde) : undefined });
      const summary = summarize(results, ix, config.search.judgeTopK);
      writeJson(join(out, "results.json"), results);
      writeJson(join(out, "summary.json"), summary);
      const doSplit = a.split ? true : a["no-split"] ? false : config.split.enabled;
      writeJson(join(out, "run.json"), buildRunRecord({ config, configPath: a.config, ix, set, voicesFile: a.voices, voicesRead: { encoding: a.encoding, columns: { id: a["id-col"], text: a["text-col"], topic: a["topic-col"] } }, split: doSplit, searchOnly: !!a["search-only"], results: results.length, llm, batch: !!a.batch, unitsFile: a.units, hydeFile: a.hyde, rep: a.rep, agent: usesAgent ? { model: a["agent-model"], queue: a["agent-queue"]!, answers: llm.agentAnswers } : undefined }));
      const judge = [...llm.byStage.values()].filter((s) => s.stage === "judge").reduce((n, s) => n + s.calls, 0);
      if (a.units && a.hyde && !judge && !a["search-only"]) log("注意: 判定の呼び出しが 0回でした（すべてキャッシュの結果）。同じ入力で判定の揺れを測るなら、回ごとに --rep を変えてください");
      console.log(printSummary(summary));
    } else {
      throw new Error(`知らないコマンドです: ${cmd}\n\n${USAGE}`);
    }
  } finally {
    done();
  }
}

main().catch((e) => {
  if (e instanceof AgentPending) {
    // エージェントへの依頼を書き出した：答えを書いて、同じコマンドを回し直す
    const st = queueStatus(e.dir);
    console.error(`
エージェントへの依頼を書き出して止まりました: ${e.dir}`);
    for (const [s, n] of Object.entries(st.byStage)) if (n.pending || n.rejected) console.error(`  ${s}: 答え待ち ${n.pending}${n.rejected ? `、形が違って答え直し ${n.rejected}` : ""}`);
    console.error(`答え方は ${join(e.dir, "README.md")}（npm run vpg -- agent-status で一覧）。全部答えたら、同じコマンドを回し直してください`);
    process.exit(3);
  }
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
