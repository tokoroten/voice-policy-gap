// 利用者に渡すレポートに、声の原文や、困りごと・声の id が入っていないかを確かめる。
// vpg report（agent/voice_result/ に書く前）と scripts/report-check.ts が同じ判定を使う。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadVoices } from "./ingest.ts";
import type { VoiceResult } from "./types.ts";

/**
 * 分析の結果のフォルダから、ページと照らす文を集める：元の声（run.json に記録した声のファイル。analyze と同じ読み方）と、困りごとの文・文脈。
 * 声のファイルが見つからない（移した、別の PC）ときは rawFound が false（困りごとの文だけで照らす。呼ぶ側が注意を出す）
 */
export function runVoiceTexts(runDir: string, results: VoiceResult[], voicesFile?: string): { texts: { id: string; text: string }[]; rawFound: boolean; rawFile?: string } {
  const texts: { id: string; text: string }[] = [];
  for (const r of results as (VoiceResult & { unit?: Record<string, string> })[]) for (const t of [r.unit?.text, r.unit?.context]) if (t) texts.push({ id: r.id, text: t });
  const rj = existsSync(join(runDir, "run.json")) ? (JSON.parse(readFileSync(join(runDir, "run.json"), "utf-8")) as { voices?: { file?: string; read?: { encoding?: string; columns?: { id?: string; text?: string } } } }).voices : undefined;
  const file = voicesFile ?? rj?.file;
  if (!file || !existsSync(file)) return { texts, rawFound: false, rawFile: file };
  const set = loadVoices(file, { sensitivity: "confidential", publishable: false, encoding: rj?.read?.encoding, columns: rj?.read?.columns });
  for (const v of set.voices) texts.push({ id: v.id, text: v.text });
  return { texts, rawFound: true, rawFile: file };
}

/** id のような短い文字列が、前後を英数字などに挟まれずに出てくるか（a0001 が a00012 の一部に当たらないように） */
export function hasToken(page: string, token: string): boolean {
  if (!token) return false;
  const word = /[A-Za-z0-9_#-]/;
  for (let i = page.indexOf(token); i >= 0; i = page.indexOf(token, i + 1)) {
    const before = i > 0 ? page[i - 1]! : "";
    const after = page[i + token.length] ?? "";
    if (!word.test(before) && !word.test(after)) return true;
  }
  return false;
}

/**
 * 声の文の一部がページに写っていないか（n 字の連なりで見る。文をそのまま写していなくても、途中の一文を写せば当たる）。
 * common 件以上の声に出る連なりは、よくある言い方（制度の名前や決まり文句）として数えない。n 字に満たない短い声（12字以上）は、文全体で見る。
 * 返すのは、ページに写っていた声の id
 */
export function findWindowLeaks(page: string, texts: { id: string; text: string }[], n = 20, common = 3): string[] {
  const windows = new Set<string>();
  for (let k = 0; k + n <= page.length; k++) windows.add(page.slice(k, k + n));
  const shared = new Map<string, Set<string>>();
  const hit = (w: string, id: string) => { const s = shared.get(w) ?? new Set<string>(); s.add(id); shared.set(w, s); };
  for (const { id, text } of texts) {
    const t = text ?? "";
    if (t.length < n) { if (t.length >= 12 && page.includes(t)) hit(t, id); continue; }
    for (let k = 0; k + n <= t.length; k++) { const w = t.slice(k, k + n); if (windows.has(w)) hit(w, id); }
  }
  const leaked = new Set<string>();
  for (const [, who] of shared) if (who.size < common) for (const id of who) leaked.add(id);
  return [...leaked];
}

/** 声の原文（分割の文・文脈・引用・HyDE。8文字以上）と、困りごと・声の id がページに入っていないか */
export function findLeaks(page: string, results: VoiceResult[]): { checked: number; leaks: string[]; ids: string[] } {
  let checked = 0;
  const leaks: string[] = [];
  const ids = new Set<string>();
  for (const r of results as (VoiceResult & { unit?: Record<string, string>; unaware_quote?: string; hyde?: { text: string }[] })[]) {
    const raws = [r.unit?.text, r.unit?.context, r.unit?.awareness_quote, r.unit?.tried_quote, r.unaware_quote, ...(r.hyde ?? []).map((h) => h.text)].filter((x): x is string => !!x && x.length >= 8);
    for (const t of raws) {
      checked++;
      if (page.includes(t) || page.includes(JSON.stringify(t).slice(1, -1))) { leaks.push(r.id); break; }
    }
    for (const id of [r.id, r.voiceId]) if (id && hasToken(page, String(id))) ids.add(String(id));
  }
  return { checked, leaks, ids: [...ids] };
}
