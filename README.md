# voice-policy-gap

**現場の声と制度のズレを測る一式**　｜　[English](README.en.md)

相談や悩みの投稿などの「声」を、制度・施策・相談窓口の案内などの文書と照らし合わせ、どこにズレがあるかを見つけるための一式です。AI のエージェント（Claude Code、Codex、OpenCode など）が手順書に従って作業し、数字は固定した道具で出します。

ズレは2種類に分けて測ります。

- **言語的なズレ**：声の言葉のままでは、応えている文書に届かない（検索で見つからない）。言い換え（HyDE・逆HyDE）で橋渡しできる
- **内容的なズレ**：言い換えても、文書を読み込んでも、応えている記述が無い。施策の追加・拡充の候補になる

> 試作の段階です（版 0.2）。判定は LLM が行うため、報告に使う前に、現場の人による抜き取りの確かめが必要です。

## できること

| 使い方 | 向いている場面 | 手順書 |
|---|---|---|
| **制度の Wiki と照らす** | 声が数十〜数百件。照らす側が多数の制度（国や自治体の制度、支援メニュー） | `agent/guide/procedures.md` 4.2、`agent/guide/tools.md` 5.0 |
| **声ごとの照合**（推奨） | 声が数千〜数十万件。照らす側が少数の文書（施策の計画、案内、教材、規約など） | `agent/guide/bulk.md` 4.7 |
| **クラスタの照合** | 同上。全体を早く見渡したいとき（クラスタの中の少数の声は埋もれやすい） | `agent/guide/bulk.md` 4.6 |

- 制度の Wiki：制度の原本を、ページの型（対象、要件、支援、対象外、相談先）に整え、引用で裏付けます。Wiki が正本で、検索や照合はそこから作ります
- 声ごとの照合：声一件ずつを文書の全文に照らし（「あり／一部／なし」）、どの文書にも応えられていない声だけから、話題を作って要約します。話題には入れる基準・入れない基準を持たせ、全件に当てはめてから件数で選び、純度と要約の裏付けを別に確かめます
- 小さな声を落としません：数の多い困りごとは、誰の目にも入り、自然と手が打たれます。制度が見落とすのは、件数で選ぶとどの段でも落ちる声です。大きな話題に入らなかった声で小さな話題を作り直し、それでも残った声は一件ずつ照らし直して、重要度（重さ・急ぎ・隙間の深さ・具体性）の順に並べます。件数では選びません（`agent/guide/bulk.md` 4.7.5）
- 報告：数字は ①届く ②選ぶ ③正しい の層に分けて示し、再現できる層で言います（`docs/research-design.md`）

## 声と制度のぶつけ方

声の側と制度の側を、それぞれ照らしやすい形に整えてから、3つの道でぶつけます。

```mermaid
flowchart TB
  V0["声<br/>（相談・投稿・自由記述）"]
  V1["困りごと<br/>（1件の声から1〜3個。本人の言葉を写さない言い換え）"]
  V2["クラスタ<br/>（埋め込みで似た困りごとをまとめる）"]
  VH["想像した制度の文<br/>（HyDE：困りごとから作る。行政の言葉）"]
  PH["想像した声<br/>（逆HyDE：制度だけから作る。声は使わない。本人の言葉）"]
  P1["制度の側<br/>制度の Wiki（多数の制度）／文書の項目（少数の文書）"]
  V0 --> V1
  V1 --> V2
  V1 -. "HyDE" .-> VH
  P1 -. "逆HyDE" .-> PH
  V1 == "① 直接：一件ずつ照らす" ==> P1
  VH -- "② HyDE で比べる：行政の言葉どうし" --> P1
  PH -- "② 逆HyDE で探す：本人の言葉どうし" --> V1
  V2 == "③ クラスタごとに照らす" ==> P1
  classDef voice fill:#fff4d6,stroke:#b08a2e,color:#222
  classDef policy fill:#dcecff,stroke:#3d6fa8,color:#222
  classDef made fill:#ffffff,stroke:#888,stroke-dasharray:4 3,color:#222
  class V0,V1,V2 voice
  class P1 policy
  class VH,PH made
```

| 道 | 何と何をぶつけるか | 強み | 弱み | 手順書 |
|---|---|---|---|---|
| ① 直接 | 困りごと ↔ 制度のページ・文書の項目 | いちばん細かい。小さな声も落とさない | 件数だけ費用がかかる。素の検索では、言葉の違いで届かない | `agent/guide/bulk.md` 4.7、`agent/guide/procedures.md` 4.2 |
| ② HyDE・逆HyDE | 想像した制度の文 ↔ 制度、困りごと ↔ 想像した声 | 声と制度の言葉の違いを埋める。どこまで言い換えで届くか（言語的なズレ）を測れる | 検索の段の工夫で、合うかどうかは別に判定する | `agent/guide/procedures.md` 4.2、`agent/guide/bulk.md` 4.6.6 |
| ③ クラスタ | クラスタ ↔ 文書 | 安く、全体の地図が早く見える | クラスタの中の少数の声が埋もれる | `agent/guide/bulk.md` 4.6 |

- 制度の側は、多数の制度なら Wiki に整え（対象・要件・支援・相談先）、少数の文書なら段落の項目に分けます
- 声ごとの照合（4.7）は、①で照らして、どの文書にも応えられていない困りごとだけを話題にまとめます。話題に入らなかった声は、小さな話題に作り直し、それでも残った声は一件ずつ見直します。③の地図と重ねて使います

## はじめに

1. Node.js 22 以上を入れ、このフォルダで `npm ci` を回す（Windows の PowerShell では `npm` の代わりに `npm.cmd`）。入れ方が分からなければ、先に 3 を行う。エージェントが Node.js の有無を調べ、無ければ入れるところから、一つずつ聞きながら進めます
2. `npm run env-check` で、LLM の環境の手がかりを集める
3. エージェントで**このフォルダ（`README.md` がある、いちばん上のフォルダ）**を開き、「初回の環境確認をして」と頼む。エージェントは、入口の `AGENTS.md` から手順書の本体 `agent/AGENTS.md` を読み、初回の環境確認（`agent/guide/setup.md`）を進めます。現場の設定 `agent/SITE.md` も一緒に埋めます
4. 使い方に合わせて、照らす側と声を置き、「声を分析して」と頼む（下の表）

| | 制度の Wiki と照らす | 少数の文書に、大量の声を照らす |
|---|---|---|
| 照らす側 | 資料を `agent/policy_unprocessed/` に置いて取り込む（`agent/policy_wiki/` ができる）か、見本（`examples/`）から始める（`agent/guide/procedures.md` 4.0） | 文書のファイルを `data/local/` の下に置く |
| 声 | `agent/voice_unprocessed/` に置く | `data/local/` の下に置く（置くだけでは読まれない。設定に場所を書く） |
| 設定 | 要らない（測定の設定は一番上の `vpg.candidate.config.json`） | `agent/bulk.config.example.json` を `agent/bulk.config.json` に写し、文書と声の場所、声の場の説明を書く（`agent/guide/bulk.md` 4.6.1） |
| 結果 | 数字は `data/local/runs/`。確かめたレポートの完成版だけを `agent/voice_result/` に置く | 途中の結果とレポートの下書きは、設定の `run`（`data/local/` の下でないと道具が止まる）。確かめた完成版を `agent/voice_result/` に置く |

- 埋め込みは手元で計算します（bge-m3。初回に約 560MB のモデルを Hugging Face から取得します。声は外に送りません）
- 制度の Wiki との照合は、開いたエージェントが道具の書き出した依頼に答えて進めるので、API の鍵は要りません。大量の声は、LLM の API で回します。呼び先は Anthropic（既定。Message Batches）、OpenAI（Batch API）、OpenRouter、手元の LLM、OpenAI 互換（Azure OpenAI、Google Gemini など）から選べます。どの鍵を使うかは、初回の対話でエージェントが確かめます（鍵の値は `.env` に書き、チャットには貼りません）。費用は、回す前に試しの実測から見積もります

## フォルダ

| 場所 | 中身 |
|---|---|
| `AGENTS.md`、`CLAUDE.md` | エージェントへの入口。手順書の本体 `agent/AGENTS.md` を読ませる |
| `.agents/skills/`、`.claude/skills/` | skill（行政に向けたレポートづくり `vpg-report`）。中身は同じで、エージェントごとに読む場所が違う |
| `agent/` | 手順書（`AGENTS.md` が毎回読む核、`guide/` が作業ごとの手順）、現場の設定（`SITE.md`）、道具（`tools/`）、Wiki と声の置き場 |
| `data/local/` | 声と、声から作ったもの（途中の結果、測定の数字、発見の層の結果）。Git に入れない。道具は、声を含む出力をリポジトリの中ではここにしか書かない |
| `data/work/` | 制度から作る検索の索引やキャッシュ（声は入らない。作り直せるので Git に入れない） |
| `data/external/` | 利用条件のある外部データ（公開の相談データなど。手元だけで使う） |
| `MANIFEST.json` | 配布物の一覧とハッシュ（受け取った一式が欠けていないかを確かめる） |
| `vpg.candidate.config.json` | 測定の設定（既定。LLM の仕事は開いたエージェントが答える） |
| `vpg.candidate-api.config.json` | 測定の設定（LLM の API で一括に回すとき） |
| `vpg.config.json` | 試作の初めの設定（試験と、比べるときだけ使う） |
| `config/` | 測定の設定から読む部品（逆HyDE で想像する人の一覧など） |
| `src/`、`scripts/` | 測定の道具（検索、HyDE・逆HyDE、判定、集計、一致の度合い） |
| `prompts/` | 測定の層の指示文（判定の基準 `fit_criteria.md` は、判定と正解づけで同じ文を使う） |
| `docs/` | 設計（`design.md`、`wiki-design.md`）、研究の設計（`research-design.md`）、AI を現場に仕えさせる仕組みの検討（`kami.md`） |
| `examples/` | 見本：試作で作った国の制度の Wiki（福祉・労働・医療・子育て・教育・法律の 73制度） |
| `test/` | 試験（`npm test`） |

`agent/` の中の名前：`policy_processed/` は取り込み済みの原本（Wiki の引用を照らす先）、`voice_processed/` は照合を終えた声の入力、`history/journal/` は人が読む作業記録、`history/versions/` は戻すための履歴の写し、`policy_wiki_snapshots/` は測定に使った Wiki の版です。

## 声の扱い

- 声と、声から作ったもの（要約、埋め込み、判定の結果）は、このリポジトリに入れません（`.gitignore` で外しています）
- 制度の原本（`agent/policy_unprocessed/`、`agent/policy_processed/`）、履歴の写し（`agent/history/versions/`）、現場の設定（`agent/bulk.config.json`）も、既定で Git から外しています。原本は利用条件を確かめ、公開してよいものだけを追跡してください
- 作業記録（`agent/history/journal/`）と現場の設定（`agent/SITE.md`）は、引き継ぎのために追跡します。現場の事情を書くので、公開するリポジトリでは外してください（`.gitignore` にコメントにした行があります）
- 声が通る LLM は、現場が認めた環境（入力を学習に使わない契約のエンタープライズの環境か、手元の LLM）だけにします（`agent/AGENTS.md` 規則 9、`docs/research-design.md` 8章）
- 報告には、複数の声をまとめた話題の要約と件数だけを載せます。声の原文も、一件ずつの言い換えも載せません
- このフォルダを丸ごと ZIP にして渡すと、`.gitignore` は効きません。ほかの現場に一式を渡すときは、使っているフォルダではなく、元の配布物（ZIP か、リポジトリの配布の版）から渡してください

## 方法の出どころ

- HyDE（Gao ほか 2022）、逆HyDE（文書から想定される問いを作る方式）
- 話題づくりと要約：TopicGPT、LLooM、GoalEx、TnT-LLM、Google Jigsaw の Sensemaker、divcon の考え方を参考にしています（`agent/guide/bulk.md` 4.7.1）
- 制度の Wiki：LLM が保守する Wiki の考え方（`docs/wiki-design.md`）

## ライセンス

[MIT](LICENSE)（コードと手順書）。`examples/*/policy_processed/` の原本は、各発行元の文書の写しで、MIT の対象外です。各ファイルの先頭に、出典と利用条件を書いています。
