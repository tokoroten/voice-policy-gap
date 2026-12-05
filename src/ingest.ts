// 入力の取り込み。制度データ（README の形式の JSON）と、声のファイル（JSONL / JSON / CSV）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { Program, Sensitivity, Voice, VoiceSet } from "./types.ts";

// ---- 制度 ----

/** ファイルかフォルダ（中の *.json をすべて）から制度を読み、形を検証する */
export function loadPrograms(path: string): Program[] {
  const files = statSync(path).isDirectory()
    ? readdirSync(path).filter((f) => f.endsWith(".json")).sort().map((f) => join(path, f))
    : [path];
  const out: Program[] = [];
  const seen = new Set<string>();
  const errors: string[] = [];
  for (const f of files) {
    const items = JSON.parse(readFileSync(f, "utf-8")) as Program[];
    if (!Array.isArray(items)) throw new Error(`${f}: 制度の配列ではありません`);
    for (const [i, p] of items.entries()) {
      const where = `${basename(f)}[${i}]`;
      if (!p.id || !p.name) errors.push(`${where}: id と name が要ります`);
      if (seen.has(p.id)) errors.push(`${where}: id が重複しています（${p.id}）`);
      if (!Array.isArray(p.requirements)) errors.push(`${where}: requirements が配列ではありません`);
      if (!Array.isArray(p.sources) || p.sources.length === 0) errors.push(`${where}: 出典（sources）がありません`);
      seen.add(p.id);
      out.push({ ...p, domain: p.domain ?? basename(f, ".json") });
    }
  }
  if (errors.length) throw new Error("制度データの形が正しくありません:\n" + errors.join("\n"));
  return out;
}

/** 検索・逆HyDE に使う本文。制度名・概要・本文・受けられる支援・対象外（e5 の上限に収まる長さに切る） */
export function programText(p: Program, maxChars = 700): string {
  const parts = [p.name, p.summary, p.body, p.benefits, p.exclusions ? `対象外: ${p.exclusions}` : undefined];
  return parts.filter(Boolean).join("\n").slice(0, maxChars);
}

// ---- 声 ----

export interface VoiceFileOptions {
  name?: string;
  sensitivity: Sensitivity;
  publishable: boolean;
  license?: string;
  /** 列名（CSV と JSON 共通）。既定は id / text / topic */
  columns?: { id?: string; text?: string; topic?: string };
  /** CSV の文字コード。行政の CSV は shift_jis のことがある */
  encoding?: string;
}

export function loadVoices(path: string, opt: VoiceFileOptions): VoiceSet {
  const ext = extname(path).toLowerCase();
  const buf = readFileSync(path);
  const text = new TextDecoder(opt.encoding ?? "utf-8").decode(buf).replace(/^﻿/, "");
  let rows: Record<string, unknown>[];
  if (ext === ".jsonl") rows = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
  else if (ext === ".json") rows = JSON.parse(text);
  else if (ext === ".csv" || ext === ".tsv") rows = parseCsv(text, ext === ".tsv" ? "\t" : ",");
  else throw new Error(`声のファイルの形式が分かりません: ${ext}（.jsonl / .json / .csv / .tsv）`);

  const c = {
    id: opt.columns?.id ?? "id",
    text: opt.columns?.text ?? "text",
    topic: opt.columns?.topic ?? "topic",
  };
  const voices: Voice[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const t = String(r[c.text] ?? "").trim();
    if (!t) return;
    const id = String(r[c.id] ?? `v${String(i + 1).padStart(5, "0")}`);
    if (seen.has(id)) throw new Error(`声の id が重複しています: ${id}`);
    seen.add(id);
    const topic = r[c.topic] != null ? String(r[c.topic]) : undefined;
    voices.push({ id, text: t, topic, attributes: r.attributes as Voice["attributes"], source: basename(path) });
  });
  return { name: opt.name ?? basename(path, ext), sensitivity: opt.sensitivity, publishable: opt.publishable, license: opt.license, voices };
}

/** RFC 4180 の CSV（引用符の中の改行・カンマ・"" に対応）。1行目は列名 */
export function parseCsv(text: string, sep = ","): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((x) => x !== ""));
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, j) => [h.trim(), r[j] ?? ""])));
}
