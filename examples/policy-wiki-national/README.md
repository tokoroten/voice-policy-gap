# 見本：試作の Wiki（国の制度）

試作（2026年11月）で作った、国の制度の Wiki です。**ページの型、引用の付け方、不足の台帳と調査の記録の書き方の見本**として置いています。現場の Wiki は `agent/policy_wiki/` に作ります。範囲が国の制度と重なる現場では、`npx tsx agent/tools/wiki-from-example.ts` で、この見本を初版として写せます（利用者が認めたときだけ。agent/guide/procedures.md 4.0）。

- `policy_wiki/`：制度のページ（programs）、場面（situations）、概念（concepts）、目次
- `policy_processed/`：原本のうち「再配布可」の 91件。ほかの 21件は入れていない（EXCLUDED_SOURCES.md）
- `policy_requests.md`、`policy_research/`：不足の台帳と、調査の記録
- `source-licenses.json`：原本の出どころごとの利用条件（国の機関のサイトについての試作の判断。使う前に確かめ直す）

注意：
- 入れなかった原本を引いているページは、引用を原本と照らせない。写したあとの wiki-check では「未検証」として数える（`policy_processed/.not-distributed.txt` の一覧）。報告の前に、原本を取り直すか、ページを外す
- 内容は試作時点のもの。制度は変わるので、現場で使う前に原本を取り直して確かめる
- 声や、声から作ったものは入っていない
- `policy_processed/` の原本は、各発行元のウェブサイトの文書を、この見本のために加工したもの（必要な部分の抜き出し、「（中略）」での省略、取り出せなかった箇所の注記）。出典（発行元と URL）と利用条件は各ファイルの冒頭にある。発行元が作った文書そのものではない。MIT の対象外
