// 声（困りごと）の文から、Wiki のベクトルで合いそうな制度を探す（手元で計算。API の鍵は要らない）。
// 発見の層の入口探し（guide/procedures.md 4.2 の 2）に使う。どのチャンク（単位・相談の例・対象外）で当たったかも出す。
// 注意：ここで届いたことを「検索で届く」の証拠にするときは、種類を固定して使う（unit だけ＝素、unit＋example＝話し言葉の例を橋にした検索）。
// usage:
//   npx tsx agent/tools/wiki-search.ts "家賃が払えなくて追い出されそう" [--k 10] [--kinds unit,example] [--json]
//   npx tsx agent/tools/wiki-search.ts --file <困りごとの jsonl（id, text）> [--k 10] [--kinds unit] --json > 結果.json
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Embedder } from "../../src/embed.ts";
import { embeddingConfig, loadVectors, searchVectors, type ChunkKind } from "./wiki-vectors.ts";

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { k: { type: "string", default: "10" }, kinds: { type: "string", default: "unit,example" }, file: { type: "string" }, json: { type: "boolean" }, vectors: { type: "string" }, config: { type: "string" } } });
const v = loadVectors(o.vectors);
const config = embeddingConfig(o.config);
if (config.embedding.model !== v.meta.model || (v.meta.dtype && v.meta.dtype !== config.embedding.dtype)) throw new Error(`ベクトルのモデル（${v.meta.model} ${v.meta.dtype ?? ""}）と、問い合わせのモデル（${config.embedding.model} ${config.embedding.dtype}）が違います`);
const kinds = o.kinds!.split(",").map((s) => s.trim()) as ChunkKind[];
const items = o.file
  ? readFileSync(o.file, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id: string; text: string; context?: string })
  : [{ id: "q", text: positionals.join(" ") }];
if (!items.length || !items[0]!.text) throw new Error("usage: wiki-search.ts \"<困りごとの文>\" か --file <jsonl>");
const qv = await new Embedder(config).embed(items.map((x) => [x.text, x.context].filter(Boolean).join("\n")), "voice", "問い合わせ");
const results = items.map((it, i) => ({ id: it.id, hits: searchVectors(v, qv[i]!, { kinds, k: Number(o.k) }) }));
if (o.json) console.log(JSON.stringify({ vectors: { model: v.meta.model, wikiHash: v.meta.wikiHash }, kinds, results }, null, 1));
else for (const r of results) {
  console.log(`■ ${r.id}（種類: ${kinds.join("＋")}、Wiki の版 ${v.meta.wikiHash}）`);
  r.hits.forEach((h, n) => {
    const why = Object.entries(h.best).map(([k, b]) => `${k} ${b!.score.toFixed(3)}「${b!.text.replace(/\s+/g, " ").slice(0, 50)}…」`).join(" ／ ");
    console.log(`  ${String(n + 1).padStart(2)}. ${h.program}  ${why}`);
  });
}
