// LLM Wiki をチャンクごとに手元でベクトルにして保存する（wiki-vectors.ts）。Wiki を変えたら回す。
// 文が変わっていないチャンクは前のベクトルを使い回すので、2回目からは速い。
// usage: npx tsx agent/tools/wiki-embed.ts [--wiki <Wiki か版の写しのフォルダ>] [--out <保存先>] [--config vpg.candidate.config.json]
//   既定：今の Wiki（policy_wiki/）→ policy_wiki_vectors/。版の写し（policy_wiki_snapshots/<版>）を渡すと、保存先は policy_wiki_vectors/<版>/（funnel・d-clusters は実行の記録の版から、この場所を探す）
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildVectors, embeddingConfig, vectorsDirFor } from "./wiki-vectors.ts";
import { WIKI_DIR } from "./wiki.ts";

const { values: o } = parseArgs({ options: { wiki: { type: "string" }, out: { type: "string" }, config: { type: "string" } } });
const wiki = resolve(o.wiki ?? WIKI_DIR);
const out = resolve(o.out ?? vectorsDirFor(wiki));
const t0 = Date.now();
const v = await buildVectors(wiki, out, embeddingConfig(o.config));
const m = v.meta as typeof v.meta & { reused?: number };
console.log(`Wiki のベクトルを保存しました: ${out}`);
console.log(`  チャンク ${v.chunks.length}件（単位 ${m.counts.unit}、相談の例 ${m.counts.example}、対象外 ${m.counts.exclusion}）、使い回し ${m.reused ?? 0}件、${m.dim}次元、モデル ${m.model}、${((Date.now() - t0) / 1000).toFixed(1)}秒`);
console.log(`  Wiki の版（チャンクのハッシュ）${m.wikiHash}`);
