// 正解（gold）のファイルを読む。funnel・check-sheet・stability・d-clusters で共通。
// - 指定はファイルか、名前に * を1つ含む型（例："data/local/funnel/gold-*.json"）
// - 型に合ったファイルが正解の形（{id, fits[]} の配列）でなければ止める。補助のファイル（入力の一覧など）を黙って正解として読まないため
// - 同じ困りごとの id が2つのファイルにあれば止める（どちらを使うか決められないため）
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export type GoldFit = { program: string; unit?: number; content_fit: "yes" | "partial" | "listen_only"; eligibility: string; failed?: string; reason?: string };
export type Gold = { id: string; policy_relevant: boolean; fits: GoldFit[]; need_if_none?: string; read?: string[] };

export function goldFiles(pattern: string): string[] {
  if (!pattern.includes("*")) {
    if (!existsSync(pattern)) throw new Error(`正解のファイルがありません: ${pattern}`);
    return [pattern];
  }
  const dir = dirname(pattern);
  const re = new RegExp(`^${basename(pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => re.test(f)).sort().map((f) => join(dir, f)) : [];
  if (!files.length) throw new Error(`正解のファイルが見つかりません: ${pattern}`);
  return files;
}

const isGold = (x: unknown): x is Gold => !!x && typeof x === "object" && typeof (x as Gold).id === "string" && Array.isArray((x as Gold).fits) && typeof (x as Gold).policy_relevant === "boolean";

export function loadGold(pattern: string): { files: string[]; gold: Map<string, Gold> } {
  const files = goldFiles(pattern);
  const gold = new Map<string, Gold>();
  const from = new Map<string, string>();
  for (const f of files) {
    let data: unknown;
    try { data = JSON.parse(readFileSync(f, "utf-8").replace(/^﻿/, "")); } catch (e) { throw new Error(`正解のファイルを JSON として読めません: ${f}（${(e as Error).message}）`); }
    if (!Array.isArray(data) || !data.length || !data.every(isGold))
      throw new Error(`正解の形（{id, policy_relevant, fits[]} の配列）ではないファイルが、正解の指定（${pattern}）に入っています: ${f}\n  正解でないファイル（入力の一覧、補助のメモなど）は、別の名前か別のフォルダに置いてください`);
    for (const g of data) {
      if (from.has(g.id)) throw new Error(`同じ困りごと ${g.id} の正解が2つのファイルにあります: ${from.get(g.id)} と ${f}`);
      from.set(g.id, f);
      gold.set(g.id, g);
    }
  }
  return { files, gold };
}
