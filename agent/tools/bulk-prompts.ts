// クラスタの照合（guide/bulk.md）で LLM に渡す指示。分野に依らない文だけをここに書き、
// 現場ごとのこと（声の場の説明、旗の基準、守ることの追加）は設定ファイルから差し込む。
import { type BulkConfig, docShort } from "./bulk-lib.ts";

const docsLine = (cfg: BulkConfig) => cfg.documentsContext ?? cfg.documents.map((d) => d.name).join("、");
const bullets = (xs: string[] | undefined) => (xs ?? []).map((x) => `- ${x}`).join("\n");

/** 抽出（4.6.4）：声から困りごとを取り出し、HyDE の文を書く */
export function extractInstructions(cfg: BulkConfig, forBatch: boolean) {
  const flags = cfg.extract.flags ?? [];
  const ex = cfg.extract.examples?.length ? `例の形：${cfg.extract.examples.map((x) => `「${x}」`).join("")}` : "";
  const flagSteps = flags.map((f, i) => f.type === "bool"
    ? `${3 + i}. \`${f.key}\`（${f.label}）：基準に当てはまれば 1、なければ 0`
    : `${3 + i}. \`${f.key}\`（${f.label}）：基準に当てはまる内容が書かれていれば、それを一般化して1文（40字以内）。なければ null`).join("\n");
  const flagCriteria = flags.map((f) => `### ${f.key}（${f.label}）\n${f.criteria.trim()}`).join("\n\n");
  const example = (skip: boolean) => {
    const fv = flags.map((f) => `"${f.key}":${f.type === "bool" ? "0" : "null"}`).join(",");
    return skip
      ? `{"sid":"a0002","skip":"他の投稿への返事だけ","units":[]${fv ? "," + fv : ""}}`
      : `{"sid":"a0001","skip":null,"units":[{"t":"...","h":"..."}]${fv ? "," + fv : ""}}`;
  };
  const answer = forBatch
    ? "スキーマに合う JSON で答える。items に、入力のすべての sid について入力と同じ順に1つずつ。対象外でなければ skip は空文字。text の旗が無ければ空文字。"
    : `答えのファイルには、次の形の JSON の配列だけを書く（前置き・説明・コードの囲みは付けない）。入力のすべての \`sid\` について、入力と同じ順に1つずつ。\n\n\`\`\`\n[${example(false)},\n ${example(true)}]\n\`\`\``;
  return `# 依頼：声から困りごとを取り出し、HyDE の文を書く

${cfg.extract.context.trim()}

## 守ること
- 声の原文を写さない。困りごとは、自分の言葉で一般化して書く（人名・地名・団体名・固有の出来事の細部は書かない）
- 渡されたファイルだけで答える。ほかのファイル・ウェブを見ない
- 1件ずつ独立に判断する
${bullets(cfg.extract.rules)}

## 1件の声ごとにすること
1. **対象外か**を決める。対象外なら \`skip\` に理由を短く書き、\`units\` は空にする
2. 対象なら、**困りごと**を 1〜3 個取り出す（\`units\`）。1つの声に別々の困りごとがあれば分ける
   - \`t\`：困りごと。本人の立場で、状況と、何が困るか・何が足りないかが分かる1文（20〜60字）。${ex}
   - 気持ちだけの声も、困りごととして取り出す（何についての気持ちかが分かるように）
   - \`h\`：**HyDE の文**。この困りごとに応える文書（${docsLine(cfg)}）に書かれていそうな一節を、その文書の書き方で 60〜150字で想像して書く。実在の文書を思い出して写すのではなく、「こういう施策・説明・窓口があれば応えられる」という文にする
${flagSteps}

## 判定の基準（迷ったら、書かれている言葉だけで決める）

### skip（対象外）にするもの
- 書き手本人の困りごと・要望が書かれていないもの：ほかの声への感想・共感・励まし・助言だけ、挨拶や雑談だけ、意味が取れないもの
- 短すぎる・断片的で、何に困っているのか読み取れないもの
${bullets(cfg.extract.skip)}
- 困りごとを推測で作らない

${flagCriteria}

## 答えの形
${answer}
`;
}

/** 抽出の答えの JSON スキーマ（一括処理用） */
export function extractSchema(cfg: BulkConfig) {
  const flags = cfg.extract.flags ?? [];
  const props: Record<string, unknown> = {
    sid: { type: "string" }, skip: { type: "string" },
    units: { type: "array", items: { type: "object", additionalProperties: false, required: ["t", "h"], properties: { t: { type: "string" }, h: { type: "string" } } } },
  };
  for (const f of flags) props[f.key] = f.type === "bool" ? { type: "integer", enum: [0, 1] } : { type: "string" };
  return {
    type: "object", additionalProperties: false, required: ["items"],
    properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["sid", "skip", "units", ...flags.map((f) => f.key)], properties: props } } },
  };
}

/** 逆HyDE（4.6.5）：項目から、それで助かるはずの人が書きそうな声を想像する */
export function rhydeInstructions(cfg: BulkConfig, forBatch: boolean) {
  const n = cfg.rhyde?.n ?? 4;
  const writer = cfg.rhyde?.writer ?? "その項目が届けば助かるはずの人";
  const style = cfg.rhyde?.style ?? "声を集めた場に書きそうな、短い声";
  const answer = forBatch
    ? "スキーマに合う JSON で答える。items に、入力のすべての id について、入力と同じ順に1つずつ。"
    : `JSON の配列だけ（前置きやコードの囲みを付けない）。入力のすべての id について、同じ順に。\n[{"id":"doc-1","direct":true,"v":[${Array(n).fill('"..."').join(",")}]}]`;
  return `# 依頼：逆HyDE（文書の項目から、それを必要とする人の声を想像する）

入力は、文書（${docsLine(cfg)}）を項目に分けたものです。

## 1項目ごとにすること
${writer}が、${style}を **${n}つ** 想像して書く（各 20〜80字）。
- 文書の言葉（「施策」「体制」「推進」など）を使わず、本人の話し言葉で書く。状況と困りごとが分かるように
- ${n}つは、立場や言い方を変える（例：本人が困っている／身近な人のことで困っている／助けを求めたいが言えない／制度を知らない）
- 項目が体制づくり・研究・統計など、人の困りごとに直接つながらないものなら、\`direct\` を false にし、それでも関係しうる声を書く
${bullets(cfg.extract.rules)}

## 答えの形
${answer}
`;
}
export function rhydeSchema(n: number) {
  return {
    type: "object", additionalProperties: false, required: ["items"],
    properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "direct", "v"], properties: { id: { type: "string" }, direct: { type: "boolean" }, v: { type: "array", items: { type: "string" }, minItems: n, maxItems: n } } } } },
  };
}

/** Agentic RAG（4.6.8）：クラスタごとに、エージェントが文書を辿って判定する */
export function ragInstructions(cfg: BulkConfig, paths: { items: string; packets: string; answers: string; texts: string[] }) {
  const c = cfg.rag?.criteria ?? {};
  const docs = cfg.documents.map((d) => `${d.key}＝${d.name}`).join("、");
  const docJson = cfg.documents.map((d) => `"${d.key}":{"status":"あり|一部|なし","items":["${d.key}-..."],"note":"40字以内","update":"... または null"}`).join(",\n         ");
  return `# 依頼：困りごとのクラスタを、照らす側の文書で確かめる（Agentic RAG）

${(cfg.rag?.context ?? cfg.extract.context).trim()}

声から取り出した困りごと（すでに言い換えた文）を、似たもの同士の「クラスタ」にまとめてあります。クラスタごとに、文書がその困りごとに応えているかを、**文書を自分で辿って**確かめてください。

## 照らす側の文書（ここに挙げたもののほかは読まない）
- \`${paths.items}\`：文書を項目に分けたもの（\`doc\` が ${docs}）
- 原文：${paths.texts.map((t) => `\`${t}\``).join("、")}（長い文書は Grep で語を探し、該当の前後を Read で読む）
- クラスタの資料：\`${paths.packets}\`（困りごとの言い換え文、旗の例、検索で上位に来た項目）

## クラスタごとにすること
1. 資料を読み、クラスタの**名前**（20字以内）と**説明**（80字以内。どんな状況の、何が困るか）を書く。クラスタがまとまっていなければ、主なものを名前にし、説明にそう書く
2. 文書ごとに、クラスタの困りごとに応える項目を探す。検索の上位は参考にとどめ、**クラスタに合わせて、ほかの言い方でも Grep して**探す（本人の言葉、制度の言葉、窓口や施策の名前）。見つけたら原文を読んで中身を確かめる
3. 文書ごとに判定する
   - \`あり\`：${c.あり ?? "項目が、このクラスタの状況に直接応え、本人が自分のことだと分かる書き方になっている（対象と中身が合う）"}
   - \`一部\`：${c.一部 ?? "関係する項目はあるが、一般的な書き方にとどまる、対象や状況の一部にしか合わない、本人が使える形になっていない（行政の側の体制だけを書いたものは、ここ）"}
   - \`なし\`：${c.なし ?? "応える項目が見当たらない"}
4. **盲点**：文書を合わせても応えきれていないことを、1〜2文で書く（無ければ null）。「文書に書いてあるが、本人に届く形になっていない」も盲点に含めてよい（そのときはそう書く）
5. **更新の案**：文書ごとに、どの項目に何を足せばよいかを1文で（\`docs.<文書>.update\`。無ければ null）。文書をまたぐ案は \`update\` に書く

## 守ること
- 声の原文は持っていない。資料の言い換え文も、答えにそのまま長く写さない
- 文書に書かれていないことを「ある」としない。判定の根拠は項目の id で示す（items に無い id を作らない）
${bullets(cfg.rag?.rules ?? cfg.extract.rules)}

## 答えの形（クラスタごとに1ファイル、\`${paths.answers}\`、JSON だけ）
{"id":"c01","label":"...","summary":"...",
 "docs":{${docJson}},
 "gap":"... または null","update":"... または null","searched":["Grep した語を並べる"]}
`;
}
export const docKeysLine = (cfg: BulkConfig) => cfg.documents.map((d) => `${d.key}（${docShort(d)}）`).join("、");
