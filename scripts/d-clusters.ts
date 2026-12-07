// D のクラスタ：合う制度が無かった困りごとの「要るもの」（行政の言葉の短い要約）を、手元の埋め込みで似たものどうしにまとめる。
// 内容的なズレの候補を、一つの例ではなくクラスタ（何人の声が同じものを要っているか）として示すため。
// クラスタごとに：声の数、制度の対象の困りごとに占める割合（声の単位のブートストラップの 95% 区間）、代表の要るもの、
//            Wiki で近い制度（「Wiki に無いだけ」の疑い。台帳で調べるときの手がかり。近いことは「ある」の証拠ではない）
// 入力：エージェントの正解（need_if_none）。--run を足すと、判定が「話を聞く窓口だけ」「中身のある制度なし」とした困りごとの unmet_need も使う
// 声の数が --min 未満のクラスタは、公開する報告では伏せる（声の提供元の基準で決める）
// 出力の CSV には、声から作った要約が入る。data/local/ の外に出さない
// usage: npx tsx scripts/d-clusters.ts --gold "data/local/funnel/<名前>/gold-*.json" [--run <analyze の出力>] [--sim 0.7] [--min 3] [--out data/local/funnel/<名前>/d-clusters]
//          [--vectors <Wiki のベクトル（既定は --run の Wiki の版から探す）>] [--no-wiki-vectors]
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Embedder } from "../src/embed.ts";
import type { VoiceResult } from "../src/types.ts";
import { readJson } from "../src/util.ts";
import { embeddingConfig, findVectors, searchVectors } from "../agent/tools/wiki-vectors.ts";
import { goldDir, loadGold } from "./lib/gold.ts";
import { toCsv } from "./lib/csv.ts";
import { assertPrivateOut } from "../src/privateOut.ts";

const { values: o } = parseArgs({ options: { gold: { type: "string" }, run: { type: "string" }, sim: { type: "string", default: "0.7" }, min: { type: "string", default: "3" }, out: { type: "string" }, boot: { type: "string", default: "2000" }, config: { type: "string" }, vectors: { type: "string" }, "no-wiki-vectors": { type: "boolean" } } });
if (!o.gold && !o.run) throw new Error("usage: d-clusters.ts --gold <glob> [--run <dir>] [--sim 0.7] [--min 3]");
// 既定は正解と同じ回のフォルダ
o.out ??= o.gold ? `${goldDir(o.gold)}/d-clusters` : "data/local/funnel/d-clusters";
assertPrivateOut(o.out!, "--out", "--out data/local/funnel/<案件>/<実行>/d-clusters");
const SIM = Number(o.sim), MIN = Number(o.min);

type Item = { id: string; voice: string; need: string; source: "正解" | "判定" };
const items: Item[] = [];
const denom = new Map<string, Set<string>>(); // 声 → 制度の対象の困りごと
const addDen = (voice: string, id: string) => (denom.get(voice) ?? denom.set(voice, new Set()).get(voice)!).add(id);
if (o.gold) {
  for (const g of loadGold(o.gold).gold.values()) {
    if (!g.policy_relevant) continue;
    const voice = g.id.split("#")[0]!;
    addDen(voice, g.id);
    if (!g.fits.some((f) => f.content_fit === "yes" || f.content_fit === "partial") && g.need_if_none?.trim()) items.push({ id: g.id, voice, need: g.need_if_none.trim(), source: "正解" });
  }
}
if (o.run) {
  for (const r of readJson<VoiceResult[]>(join(o.run, "results.json"))) {
    if (r.policy_relevant === false || r.category === "対象外（私的な悩み）") continue;
    const voice = r.voiceId ?? r.id.split("#")[0]!;
    addDen(voice, r.id);
    if ((r.category === "①" || r.category === "①（話を聞く窓口のみ）") && r.unmet_need?.trim() && !items.some((x) => x.id === r.id)) items.push({ id: r.id, voice, need: r.unmet_need.trim(), source: "判定" });
  }
}
const totalUnits = [...denom.values()].reduce((s, x) => s + x.size, 0);
console.log(`D の困りごと ${items.length}件（声 ${new Set(items.map((x) => x.voice)).size}件）／制度の対象の困りごと ${totalUnits}件（声 ${denom.size}件）`);
if (!items.length) process.exit(0);

// 手元で埋め込む（Wiki のベクトルと同じモデル・同じ計算のしかた）
const config = embeddingConfig(o.config);
const embedder = new Embedder(config);
const V = await embedder.embed(items.map((x) => x.need), "voice", "要るもの");
const cos = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };

// 平均連結の階層クラスタリング（似ている度合いが SIM を下回ったら止める）。件数が数千までなら十分速い
let C = items.map((_, i) => [i]);
const S = items.map((_, i) => items.map((__, j) => cos(V[i]!, V[j]!)));
const avg = (a: number[], b: number[]) => { let s = 0; for (const i of a) for (const j of b) s += S[i]![j]!; return s / (a.length * b.length); };
for (;;) {
  let best = -1, bi = -1, bj = -1;
  for (let i = 0; i < C.length; i++) for (let j = i + 1; j < C.length; j++) { const s = avg(C[i]!, C[j]!); if (s > best) { best = s; bi = i; bj = j; } }
  if (best < SIM || bi < 0) break;
  C[bi] = [...C[bi]!, ...C[bj]!];
  C.splice(bj, 1);
}

// 割合の区間：声の単位のブートストラップ
const voices = [...denom.keys()];
let seed = 20261127;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const share = (members: Set<string>) => {
  const f = (vs: string[]) => { let num = 0, den = 0; for (const v of vs) { den += denom.get(v)!.size; for (const id of denom.get(v)!) if (members.has(id)) num++; } return den ? num / den : 0; };
  const est = f(voices), bs: number[] = [];
  for (let b = 0; b < Number(o.boot); b++) bs.push(f(Array.from({ length: voices.length }, () => voices[Math.floor(rand() * voices.length)]!)));
  bs.sort((a, b) => a - b);
  return { est, lo: bs[Math.floor(bs.length * 0.025)]!, hi: bs[Math.floor(bs.length * 0.975)]! };
};

// Wiki で近い制度：実行と同じ Wiki の版のベクトルを使う。見つからなければ止める（使わないときは --no-wiki-vectors）
const runWiki = o.run && existsSync(join(o.run, "run.json")) ? readJson<{ index?: { wiki?: { dir: string } } }>(join(o.run, "run.json")).index?.wiki?.dir : undefined;
const found = o["no-wiki-vectors"] ? undefined : findVectors({ dir: o.vectors, wiki: runWiki });
const wv = found?.v;
console.log(found ? `Wiki のベクトル: ${found.dir}${found.note ? `\n注意: ${found.note}` : ""}` : "Wiki で近い制度は出しません（--no-wiki-vectors）");
const clusters = C.map((m) => {
  const rep = m.reduce((b, i) => (m.reduce((s, j) => s + S[i]![j]!, 0) > m.reduce((s, j) => s + S[b]![j]!, 0) ? i : b), m[0]!);
  const vs = new Set(m.map((i) => items[i]!.voice));
  const near = wv ? searchVectors(wv, V[rep]!, { kinds: ["unit"], k: 3 }).map((h) => `${h.program}（${h.best.unit?.score.toFixed(2)}）`) : [];
  return { size: m.length, voices: vs.size, rep: items[rep]!.need, needs: [...new Set(m.map((i) => items[i]!.need))], ids: m.map((i) => items[i]!.id), sources: [...new Set(m.map((i) => items[i]!.source))], share: share(new Set(m.map((i) => items[i]!.id))), near, hidden: vs.size < MIN };
}).sort((a, b) => b.voices - a.voices || b.size - a.size);

console.log(`\n■ クラスタ ${clusters.length}個（似ている度合い ${SIM} 以上でまとめた。声 ${MIN}件未満のクラスタは、公開では伏せる）`);
clusters.forEach((c, n) => {
  console.log(`${String(n + 1).padStart(3)}. 声 ${c.voices}・困りごと ${c.size}｜${(c.share.est * 100).toFixed(1)}%（${(c.share.lo * 100).toFixed(1)}〜${(c.share.hi * 100).toFixed(1)}）${c.hidden ? "｜公開では伏せる" : ""}`);
  console.log(`     代表: ${c.rep}${c.needs.length > 1 ? `（ほか ${c.needs.length - 1}通りの言い方）` : ""}`);
  if (c.near.length) console.log(`     Wiki で近い制度: ${c.near.join("、")}`);
});
writeFileSync(`${o.out}.json`, JSON.stringify({ sim: SIM, min: MIN, items: items.length, totalUnits, clusters }, null, 1), "utf-8");
writeFileSync(`${o.out}.csv`, toCsv([["番号", "声の数", "困りごとの数", "割合", "下限", "上限", "公開では伏せる", "代表の要るもの", "ほかの言い方", "Wiki で近い制度", "調べた結果（台帳：データに無い／調査済み・制度なし など）"], ...clusters.map((c, n) => [n + 1, c.voices, c.size, c.share.est.toFixed(4), c.share.lo.toFixed(4), c.share.hi.toFixed(4), c.hidden ? "はい" : "", c.rep, c.needs.slice(1).join(" ／ "), c.near.join(" ／ "), ""])]), "utf-8");
console.log(`\n書き出しました: ${o.out}.json、${o.out}.csv（要約が入るので data/local の外に出さない）`);
console.log("次に：クラスタごとに台帳で調べ、「Wiki に無いだけ」を除く（guide/procedures.md 4.2）。残ったものを相談員が確かめ、内容的なズレの候補にする");
