// 利用者に渡すレポートに、声の原文や、困りごと・声の id が入っていないかを確かめる。
// vpg report（agent/voice_result/ に書く前）と scripts/report-check.ts が同じ判定を使う。
import type { VoiceResult } from "./types.ts";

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
