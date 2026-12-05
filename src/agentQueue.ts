// エージェントへの依頼（提供者の type が "agent" のとき。guide/tools.md 5.0）。
// 測定の道具は LLM を直接呼ばず、依頼を1件1ファイルで書き出して止まる。エージェント（Claude Code、Codex、OpenCode など）が
// 依頼を読み、答えのファイルを書く。同じコマンドを回し直すと、道具は答えの形を確かめて使い、次の工程へ進む。
// - 依頼：<dir>/<工程>-<キー>.task.json（指示文、入力、答えの JSON スキーマ、答えを書くファイルの名前）
// - 固定の前置き（判定の指示と制度の一覧など、長くて依頼をまたいで同じもの）：<dir>/system-<ハッシュ>.md。依頼からは名前で指す
// - 答え：<dir>/<工程>-<キー>.answer.json（スキーマに合う JSON。答えられないときは {"_refusal": "理由"}）
// - 形の違う答えは使わず、依頼のファイルに理由を書き足して、答え直しを待つ
// 依頼には声から作った文が入るので、置き場所は data/local の下（声を外に出さない）
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LlmRequest } from "./llm.ts";
import { sha256 } from "./util.ts";

export const DEFAULT_QUEUE = "data/local/agent-queue";

export interface AgentTask {
  id: string;
  stage: LlmRequest["stage"];
  promptVersion: string;
  sensitivity: string;
  /** 固定の前置きのファイル（同じフォルダ）。無ければ prompt だけで答える */
  system_file?: string;
  /** prompt と同じ文を、改行のまま書いたファイル（読むときはこちら） */
  prompt_file?: string;
  prompt: string;
  /** 答えの JSON スキーマ。無ければ答えは {"text": "..."} */
  schema?: Record<string, unknown>;
  answer_file: string;
  createdAt: string;
  /** 前の答えの形が違ったときの理由（答え直す） */
  rejected?: string[];
}

const README = `# エージェントへの依頼（測定の層）

測定の道具（npm run vpg）が書き出した、LLM の仕事の依頼です。1件1ファイル（\`*.task.json\`）。
**声から作った文が入るので、このフォルダの外に写さない・送らない。**

## 答え方（エージェントが行う。guide/tools.md 5.0）
1. \`npm run vpg -- agent-status\` で、答えを待っている依頼を見る
2. 依頼ごとに、\`system_file\`（あれば。同じフォルダの .md。依頼をまたいで同じ文なので、1回読めばよい）と、依頼の文（\`prompt_file\` の .md。\`prompt\` と同じ文を改行のまま書いたもの）を**最後まで**読み、その指示どおりに答える。文の中の制度の説明は、長いものは決まった字数で切ってある（わざと。切れた先を探さない）
3. 答えを \`answer_file\` に書く。\`schema\` があれば、それに合う JSON だけ（前置き・説明・コードの囲みを付けない）。無ければ \`{"text": "<答え>"}\`
4. 答えられない（指示に反する、内容が分からない）ときは \`{"_refusal": "<理由>"}\`
5. 全部書いたら、止まったのと同じコマンドを回し直す。道具が答えの形を確かめ、次の工程へ進む（形が違えば、依頼の \`rejected\` に理由が書かれ、もう一度待つ）

## 守ること（測定の層の約束。AGENTS.md 規則 7）
- **渡された文だけで答える。** Wiki や原本、ほかのファイルを読みに行かない・検索しない・ほかの依頼の答えを見ない（辿って探すと、測定ではなく探索になる）
- 依頼ごとに独立に答える（前の依頼の答えに合わせない）
- 多いときはサブエージェントに分けてよい。そのときも、依頼のファイルの中身だけを渡し、上の約束を伝える
- 答えを書いたら、依頼のファイルは消さない（記録として残る）

## ファイルの読み書きの注意
- 依頼も答えも UTF-8。答えは、エージェントのファイルを書く道具（Write など）で書くのが確か
- 一時のスクリプトを作るなら、\`work/\` に \`.cjs\`（このリポジトリの package.json は ES module なので、\`.js\` の require は動かない）。日本語の入ったスクリプトを、シェルのヒアドキュメントで作らない（引用符や括弧で壊れやすい）
`;

const fileKey = (key: string) => key.slice(0, 16);

/** JSON スキーマの簡単な検証（type、required、properties、items、enum）。違いを文で返す */
export function schemaErrors(schema: Record<string, unknown> | undefined, v: unknown, at = "$"): string[] {
  if (!schema) return [];
  const s = schema as { type?: string | string[]; required?: string[]; properties?: Record<string, Record<string, unknown>>; items?: Record<string, unknown>; enum?: unknown[]; anyOf?: Record<string, unknown>[] };
  if (s.anyOf) return s.anyOf.some((x) => !schemaErrors(x, v, at).length) ? [] : [`${at}: どの形にも合いません`];
  const types = s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type];
  const typeOf = (x: unknown) => (x === null ? "null" : Array.isArray(x) ? "array" : Number.isInteger(x) ? "integer" : typeof x);
  if (types.length && !types.some((t) => t === typeOf(v) || (t === "number" && typeOf(v) === "integer"))) return [`${at}: ${types.join("|")} のはずが ${typeOf(v)}`];
  if (s.enum && !s.enum.includes(v)) return [`${at}: ${JSON.stringify(v)} は ${s.enum.map((e) => JSON.stringify(e)).join(" / ")} のどれでもない`];
  const errs: string[] = [];
  if (typeOf(v) === "object") {
    const o = v as Record<string, unknown>;
    for (const r of s.required ?? []) if (!(r in o)) errs.push(`${at}.${r} がありません`);
    for (const [k, ps] of Object.entries(s.properties ?? {})) if (k in o) errs.push(...schemaErrors(ps, o[k], `${at}.${k}`));
  }
  if (typeOf(v) === "array" && s.items) (v as unknown[]).forEach((x, i) => errs.push(...schemaErrors(s.items, x, `${at}[${i}]`)));
  return errs;
}

export type AgentAnswer<T> = { value: T } | { refusal: string } | undefined;

/**
 * 依頼の答えを読む。答えが無ければ依頼を書き出して undefined。答えの形が違えば、依頼に理由を書き足して undefined
 */
export function agentAnswer<T>(dir: string, req: LlmRequest, key: string): AgentAnswer<T> {
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "README.md"))) writeFileSync(join(dir, "README.md"), README, "utf-8");
  const base = `${req.stage}-${fileKey(key)}`;
  const taskFile = join(dir, `${base}.task.json`);
  const answerFile = join(dir, `${base}.answer.json`);
  if (existsSync(answerFile)) {
    const raw = readFileSync(answerFile, "utf-8").replace(/^﻿/, "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let v: unknown;
    let why: string[] = [];
    try { v = JSON.parse(raw); } catch (e) { why = [`JSON として読めません: ${(e as Error).message}`]; }
    if (!why.length) {
      const o = v as Record<string, unknown> | null;
      if (o && typeof o === "object" && !Array.isArray(o) && typeof o._refusal === "string") return { refusal: o._refusal };
      let value: T | undefined;
      if (!req.schema) {
        if (o && typeof o === "object" && typeof (o as { text?: unknown }).text === "string") value = (o as { text: string }).text as T;
        else why = ['スキーマの無い依頼の答えは {"text": "..."} の形にします'];
      } else {
        why = schemaErrors(req.schema, v);
        if (!why.length) value = v as T;
      }
      if (!why.length) {
        // 答え直して形が合った：前の理由は履歴に移す（スキーマの無い依頼も。2026-11-29 まで消えず、答え直しの数と組に残った）
        if (existsSync(taskFile)) {
          const t = JSON.parse(readFileSync(taskFile, "utf-8")) as AgentTask & { rejected_history?: string[] };
          if (t.rejected?.length) writeFileSync(taskFile, JSON.stringify({ ...t, rejected: undefined, rejected_history: [...(t.rejected_history ?? []), ...t.rejected] }, null, 1), "utf-8");
        }
        return { value: value as T };
      }
    }
    // 形が違う：答え直しを待つ（理由を依頼に残す）
    const t = JSON.parse(readFileSync(taskFile, "utf-8")) as AgentTask;
    const msg = `${new Date().toISOString()} ${why.slice(0, 5).join("; ")}`;
    if (!(t.rejected ?? []).some((r) => r.endsWith(why.slice(0, 5).join("; ")))) writeFileSync(taskFile, JSON.stringify({ ...t, rejected: [...(t.rejected ?? []), msg] }, null, 1), "utf-8");
    return undefined;
  }
  if (!existsSync(taskFile)) {
    let systemFile: string | undefined;
    if (req.system) {
      systemFile = `system-${sha256(req.system).slice(0, 16)}.md`;
      if (!existsSync(join(dir, systemFile))) writeFileSync(join(dir, systemFile), req.system, "utf-8");
    }
    // prompt は JSON の中では1行になり、読む道具で途中までしか見えないことがあるので、同じ文を改行のままのファイルにも書く
    writeFileSync(join(dir, `${base}.prompt.md`), req.prompt, "utf-8");
    const task: AgentTask = { id: key, stage: req.stage, promptVersion: req.promptVersion, sensitivity: req.sensitivity, ...(systemFile ? { system_file: systemFile } : {}), prompt_file: `${base}.prompt.md`, prompt: req.prompt, ...(req.schema ? { schema: req.schema } : {}), answer_file: `${base}.answer.json`, createdAt: new Date().toISOString() };
    writeFileSync(taskFile, JSON.stringify(task, null, 1), "utf-8");
  }
  return undefined;
}

/** 依頼の工程の、手順書（guide/tools.md 5.0）の名前 */
export function taskLabel(t: Pick<AgentTask, "stage" | "promptVersion" | "schema">): string {
  const props = Object.keys((t.schema as { properties?: object } | undefined)?.properties ?? {});
  if (t.stage === "reverseHyde") return props.includes("voices") ? "逆HyDE（制度ごと）" : "逆HyDE（ペルソナ）";
  if (t.stage === "chunk") return t.promptVersion.startsWith("rhyde-") ? "逆HyDE（単位ごと）" : "支援の単位に分ける";
  return { split: "分割", hyde: "HyDE", judge: "判定" }[t.stage] ?? t.stage;
}

/** 依頼の数：答え待ち（形の違う答えを含む）・答え済み、工程ごと */
export function queueStatus(dir: string) {
  const tasks = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".task.json")) : [];
  const rows = tasks.map((f) => {
    const t = JSON.parse(readFileSync(join(dir, f), "utf-8")) as AgentTask;
    const answered = existsSync(join(dir, t.answer_file));
    return { file: f, stage: taskLabel(t), answered, rejected: !!t.rejected?.length, system: t.system_file, bytes: t.prompt.length };
  });
  const byStage: Record<string, { pending: number; answered: number; rejected: number }> = {};
  for (const r of rows) {
    const s = (byStage[r.stage] ??= { pending: 0, answered: 0, rejected: 0 });
    if (r.answered) s.answered++; else s.pending++;
    if (r.rejected) s.rejected++;
  }
  return { rows, byStage, pending: rows.filter((r) => !r.answered || r.rejected).length };
}
