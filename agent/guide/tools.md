# 道具

[AGENTS.md](../AGENTS.md) から分けた部分です（元の 5章。節の番号は元のまま）。

## 5. 道具

### 5.0 報告の数字を出す流れ（リポジトリの一番上で `npm run <名前> -- <引数>`）
報告に載せる数字は、この流れの出力からだけ出す（発見の層の探索は数字の根拠にしない。guide/procedures.md 4.2、../../docs/research-design.md 5.1）。

**LLM の仕事は、あなた（この一式を開いたエージェント）がする。** 設定 `vpg.config.json`（勧める設定。CLI の既定）は、分割・HyDE・逆HyDE・判定の提供者が `agent` になっている。道具は LLM を呼ばず、依頼を `data/local/agent-queue/<名前>/` に1件1ファイルで書き出して止まる（終了コード 3）。あなたが依頼に答え（5.0.1）、同じコマンドを回し直すと、道具は答えの形を確かめて使い、次の工程へ進む。1つのコマンドで、これを工程の数だけ繰り返す（analyze なら 分割 → HyDE → 判定 → 判定の2回目（候補を広げる分）。答えが残っていない工程は飛ばす）。
- 声が通る LLM は、あなたがつながっている環境だけ（初回の環境確認で確かめたもの。guide/setup.md 4章）。機密の声を扱うのは、SITE.md でその環境を認め、設定の `llm.providers.agent.allowConfidential` を true にしてから（道具が強制する）
- API で一括に回すとき（件数が多い、エンタープライズの API がある）は `--config vpg.api.config.json`（5.1）。`config/legacy/vpg.v0.config.json` は試作の初めの設定（試験と、比べるときに使う）
- 依頼を書き出すコマンドには `--agent-model "<エージェントと版 / モデル>"` を付ける。run.json と索引に残る（モデルを固定できないので、何が答えたかを記録する）。**値は SITE.md の「環境」の欄（`npm run env-check` が出したエージェントの版とモデル）からそのまま写す**（例 `"claude-code 2.1.318 / opus[1m]"`、`"codex-cli 0.170.0 / gpt-6.1-terra"`）。env-check でもモデルが分からない（ホームの設定を読まない現場、起動のときに指定したなど）ときは、エージェントの道具（ハーネス）が起動のときに示したモデル名を使ってよい（モデルに「あなたは何か」と聞いた答えとは違う。出どころとして「起動の表示」と書き添える。例 `"claude-code 2.1.318 / claude-opus-5-5（起動の表示）"`、`"codex-cli 0.170.0 / gpt-6.1-terra（起動の表示）"`）。それも無ければ利用者に聞く。サブエージェントのモデルは、指定しなければ親と同じとして書く。聞けなければ `"<エージェントと版> / 未確認"` と書き、作業記録にもそう書く。値は、**実際に依頼に答えるエージェント**のもの（サブエージェントや別の会話が答えるなら、そのモデル）。答える者が途中で替わったら、作業記録に、どの依頼までを誰が答えたかを書く。自分の記憶や推測でモデル名を書かない（規則 9。モデルは自分の名前や版を取り違える）。起動のときに別のモデルを指定された（Codex の `-m` など）と分かっていれば、そちらを書く

下の `<版>` は `wiki:snapshot` が作る写しの名前（例 `2026-11-28-daee3666e116`）、`<名前>` は**この分析の回の名前**。利用者が決めていなければ `run-<年月日>-<2桁の連番>`（例 `run-20261207-01`）を使い、そう決めたことを利用者に伝える。**声のファイルの名前は使わない**（相談者や施設の名前を含むことがあり、レポートの題名、作業記録、Wiki の log.md に残るため）。元のファイルとの対応は、run.json と作業記録（Git に入らない）に残る
- **回ごとに場所を分ける。** 正解・ふるい・相談員の表などは `data/local/funnel/<名前>/` の下に置き、正解は `data/local/funnel/<名前>/gold-*.json` だけを読む（`data/local/funnel/gold-*.json` のように回をまたいで読むと、前の回の正解が集計に混ざる）
- 始める前に、`data/local/runs/<名前>-r1/` と `data/local/funnel/<名前>/` が無いかを見る。**終わった回と同じ名前は使わない**（新しい名前にする。analyze は、終わった実行の結果があると止まる）。同じ名前で続けてよいのは、途中で止まった同じ回を続けるときだけ

| 順 | コマンド | すること | エージェントの仕事の量（目安） |
|---|---|---|---|
| 0 | `npm run env-check` | 環境の技術の手がかりを集める（値は出さない）。人が契約を確かめ、SITE.md に書く（guide/setup.md 4章） | なし |
| 0a | （エージェント） | 声のファイルが Excel（`.xlsx`）などで、道具が読めない形（読めるのは jsonl・json・csv・tsv）なら、元のファイルは `agent/voice_unprocessed/` に残したまま、読める形に変えた写しを `data/local/voices/<名前>.csv` に作る（列は id と本文。足りない列は利用者に聞く）。行政の CSV に多い Shift_JIS は、写しを作らず `--encoding shift_jis` で読める。以下の 0b・3 には、その写しを渡す。照合のあと `agent/voice_processed/` に移すのは、元のファイル | なし |
| 0b | `npm run voice-check -- <声のファイル>` | 声の点検（AGENTS.md 規則 10）。件数・長さ・文の途中で終わる声・重複・電話番号やメールアドレスの形。声の文は出さない。「確かめること」が出たら、照合の前に利用者に聞く | なし |
| 1 | `npm run wiki:check` → `npm run wiki:snapshot` → `npm run wiki:embed -- --wiki agent/policy_wiki_snapshots/<版>` | Wiki を検証し、版を固定し、その版のチャンクのベクトルを手元で作る（`agent/policy_wiki_vectors/<版>/`。funnel・d-clusters は run.json の版から自動で探す）。初回は埋め込みのモデル（約 560MB）を取得する（guide/setup.md 2章） | なし（約2分） |
| 2 | `npm run wiki:to-programs -- --wiki agent/policy_wiki_snapshots/<版> --out data/local/programs-wiki-<版>` → `npm run vpg -- index --programs data/local/programs-wiki-<版>/programs --chunks data/local/programs-wiki-<版>/chunks.json --out data/local/index-wiki-<版> --agent-queue data/local/agent-queue/index-<版> --agent-model "…"` | 版の写しを、測定の道具が読む制度データにし、索引（制度ごと・支援の単位ごとの逆HyDE＝その制度に届く相談の言い方と、そのベクトル）を作る。Wiki の版が索引に記録される。**Wiki の版を変えたら作り直す**。声は使わない | 依頼 = 制度の数 ×2 ＋ 単位の数（73制度・213単位で約 360件。回し直すたびに、答えが出そろった制度から次の工程（制度ごと → ペルソナ → 単位ごと）の依頼が出る。依頼の数は答え方の速さで変わるので、待ちが無くなるまで「答える → 回し直す」を繰り返す）。いちばん多いので、サブエージェントに分ける。**途中で終えてよいのは、契約の使用量の上限に実際に当たったときだけ**（そのときは利用者に伝える。答えはファイルに残るので、あとで続きから回し直せる） |
| 3 | `npm run vpg -- analyze --index data/local/index-wiki-<版> --voices <声のファイル> --out data/local/runs/<名前>-r1 --sensitivity <public か confidential> --no-publish --agent-queue data/local/agent-queue/<名前>-r1 --agent-model "…"` | 声を困りごとに分け、HyDE を作り、検索し、判定する（1回目）。機密の声は `--sensitivity confidential`。声やその加工物を配らないなら `--no-publish` | 依頼 = 声の数（分割）＋ 困りごとの数（HyDE）＋ 困りごとの数（判定）＋ 一部（判定の2回目） |
| 4 | `npm run freeze-units -- data/local/runs/<名前>-r1 data/local/units/<名前>.json` / `npm run freeze-hyde -- data/local/runs/<名前>-r1 data/local/units/<名前>-hyde.json` | 1回目の分割と HyDE をファイルに固定する。以後の analyze は `--units` と `--hyde` でこれを読む（run.json にハッシュが残る） | なし |
| 5 | `npm run vpg -- analyze ...（3 と同じ） --units data/local/units/<名前>.json --hyde data/local/units/<名前>-hyde.json --rep 2 --out data/local/runs/<名前>-r2 --agent-queue data/local/agent-queue/<名前>-r2` | 固定した入力で判定だけを回す。揺れを見るため、2回目（`--rep 2`、`-r2`）までは「声を分析して」の範囲で回す。3回目より先（`--rep 3`、`-r3` …）は、依頼の量が増えるので、回すかを利用者に聞く。**回ごとに `--rep` と依頼の置き場所を変える**（同じだと前の答えが使われ、揺れを測れない。道具が注意を出す）。答えるときも前の回の答えを見ない | 依頼 = 困りごとの数（＋2回目の分） |
| 6 | （エージェント） | 正解の下書きを付ける：サブエージェント（または自分）に `prompts/gold_brief.md` を渡し、**4 で固定した困りごと**（`data/local/units/<名前>.json` の id と文）を入力にし、辿る Wiki として**測定に使った版の写し**（`agent/policy_wiki_snapshots/<版>`）と、出力のファイルの名前を伝える。これは Wiki を辿ってよい唯一の測定の工程（正解と上限を作る側）。出力は `data/local/funnel/<名前>/gold-<名前>.json`（分けて付けたら `gold-<名前>-1.json` など、同じフォルダに）。補助のファイルは `data/local/funnel/<名前>/work/` に置き、`gold-*` の名前にしない（道具は正解の形でないファイルがあると止まる）。data/local の外に書かない | 困りごとごとに 5〜15ページを読む |
| 7 | `npm run stability -- data/local/runs/<名前>-r1 data/local/runs/<名前>-r2 ... --gold "data/local/funnel/<名前>/gold-*.json"` | 実行どうしの揺れ（一つひとつと集計）。報告には集計と幅を出す | なし |
| 8 | `npm run funnel -- --run data/local/runs/<名前>-r1 --gold "data/local/funnel/<名前>/gold-*.json" --k 3 --out data/local/funnel/<名前>/funnel-k3.json` | ① 届く（探し手の大小：キーワード＜ベクトル＜逆HyDE＜HyDE＜語彙の橋。隣どうしの差の区間）、② 選ぶ。図表用の集計 CSV（`*.ladder.csv`、声は入らない）。k は 3・5・10 を見る（既定は 3）。大小の表の「キーワード（声そのまま）」「ベクトル（声そのまま）」は、分ける前の声に当てた値（分けた困りごとの文の値は、上の表の「キーワード（BM25）」「素の埋め込み」）。Wiki のベクトルや声のファイルが見つからないときは止まる（声を移したら `--voices`） | なし |
| 9 | `npm run d-clusters -- --gold "data/local/funnel/<名前>/gold-*.json" --vectors agent/policy_wiki_vectors/<版> --sim 0.6 --out data/local/funnel/<名前>/d-clusters` | D（合う制度が無い）の「要るもの」を手元の埋め込みでクラスタにし、割合と区間、Wiki で近い制度を出す。声が少ないクラスタは公開で伏せる。`--sim` は 0.7・0.6・0.5 で見比べて選ぶ（見比べる分は `--out data/local/funnel/<名前>/work/d-clusters-sim0.7` のように work/ に出し、選んだ値で決まった名前にもう一度作る）。`--run` を付けると判定の「要るもの」も混ざり分母が変わるので、レポート（13b）には付けない | なし |
| 10 | `npm run check-sheet -- --run data/local/runs/<名前>-r1 --gold "data/local/funnel/<名前>/gold-*.json" --out data/local/funnel/<名前>/check-sheet.csv` | ③ 相談員が確かめる表（食い違いを優先した抜き取り。抽出率つき） | なし |
| 11 | `npm run kappa -- <A の表> <B の表>` | 相談員2人の一致（κ）。0.6 未満の項目は基準を話し合って直す | なし |
| 12 | `npm run estimate -- <記入した表>` | 相談員の答えを基準にした割合と区間（層別の推定）：判定の適合率、正解の適合率、D の確からしさ | なし |
| 13 | 根拠つきの版：`npm run vpg -- report --run data/local/runs/<名前>-r1 [--banner "試運転：…"]`（`data/local/runs/<名前>-r1/report.html`。困りごとごとの言い換えと判定の理由が入るので、手元で確かめるためだけに使い、配らない）→ 完成版：`npm run vpg -- report --run data/local/runs/<名前>-r1 --out agent/voice_result/report-<名前>.html [--banner "試運転：…"]` → `npm run report-check -- data/local/runs/<名前>-r1 --html agent/voice_result/report-<名前>.html --aggregate-only` | 利用者に渡すレポート。`agent/voice_result/` に書くと、道具が集計だけの形にし（困りごとごとの行・言い換え・理由を入れない）、件数が 3 未満の制度・要件・事実の行を伏せる（`--min-count` で変えられるが、下げるなら利用者に聞く）。見本から始めて未検証のページが残っている、正解が③の前、などのときは `--banner` でページの上に注意を出す（例 `--banner "試運転：見本の Wiki の未検証のページ 38、正解は相談員の確認の前"`）。道具は `agent/voice_result/` に書く前に、声の原文、困りごと・声の id、声のファイルの名前が入っていないかを確かめ、入っていれば書かずに止まる。題名は実行の名前（声のファイルの名前は使わない）。少ない数は「3 未満」と書く。report-check は、同じ確かめと、区分の件数が summary.json と同じかを見る（声と困りごとの文は、そのままの写しだけでなく、途中の一文の写し（20字の連なり）も探す。元の声のファイルは run.json の場所から読むので、声を `agent/voice_processed/` に移したあとは `--voices <声のファイル>` を付ける）。通ってから、開くファイルの場所とその回の状態（相談員の確認が済んだか、試運転か、渡してよい範囲）を添えて利用者に渡す | なし |
| 13b | （skill vpg-report）`npm run report-data -- --funnel data/local/funnel/<名前>/funnel-k3.json --d-clusters data/local/funnel/<名前>/d-clusters.json --out data/local/report/<名前>` → レポートを書く | 行政に向けたレポート：困りごとを、初めて届いた層（単純マッチ・ベクトルマッチ・言い換えマッチ・エージェントマッチ・抜け落ち）に分け、層ごとの制度と主題、抜け落ちのクラスタ、要件の壁、政策の案、イラスト（`.agents/skills/vpg-report/SKILL.md`） | レポートとイラストの依頼文を書く |
| 14 | `npm run build-release -- [--zip] [--force]` | （開発用のリポジトリだけ。この配布物には入っていない）配布物を組み立てる（`release/release.config.json` に従う）。本体は手順書・スクリプト・空のフォルダ（.gitkeep）・SITE.md などのひな形。試作の Wiki は `examples/` に見本として入れる（原本は「再配布可」だけ、ほかは URL の一覧）。声・声から作ったもの・開発中の記録は入れない。鍵・声の id・この PC の場所が紛れ込んでいたら止まる。組み立てたもので型の検査と試験を回し、MANIFEST.json（ファイルとハッシュ）を残す | なし |

#### 5.0.1 エージェントへの依頼に答える
道具が「エージェントへの依頼を書き出して止まりました」と出したら：
1. `npm run vpg -- agent-status --agent-queue <依頼の置き場所> --batch-size <N>` で、工程ごとの答え待ちの数を見る。工程の名前は、この表の名前（分割、HyDE、逆HyDE（ペルソナ）、逆HyDE（制度ごと）、支援の単位に分ける、逆HyDE（単位ごと）、判定）。`--batch-size` を付けると、答え待ちの依頼を工程ごとに N 件ずつの組にして `<置き場所>/work/batch-01.txt` … に書く（先頭の `#` の行は見出し。そのあとに、1行に1つ、依頼のファイルの場所をリポジトリの一番上からのパスで書く）。答え方は、置き場所の `README.md`
2. 依頼（`*.task.json`）ごとに、`system_file`（あれば。長い固定の前置きで、依頼をまたいで同じ）と、依頼の文（`prompt_file` の .md。`prompt` と同じ文を改行のまま書いたもの。JSON の `prompt` は1行で長く、読む道具で途中までしか見えないことがある）を読み、その指示どおりに答えて、`answer_file` に書く。`schema` に合う JSON だけを書く（説明やコードの囲みを付けない）。**`schema` の無い依頼（HyDE など）は `{"text": "<答えの文>"}` の形**。答えられないときは `{"_refusal": "<理由>"}`。依頼の文の中の制度の説明は、長いものは決まった字数で切ってある（わざと。切れた先を探さない）
3. **渡された文だけで答える**（規則 7）。Wiki や原本を読みに行かない、検索しない、ほかの依頼の答えや前の回の置き場所を見ない。依頼ごとに独立に答える。これが守られないと、測定ではなく探索になり、数字の根拠にできない
4. 多いときはサブエージェントに分ける（Claude Code の Agent、Codex のサブエージェント（`spawn_agent`。`codex exec` の一回きりの実行の中でも使える。2026-11-29 に codex-cli 0.170.0 で確かめた。**モデルは指定しない**（親のモデルを受け継ぐ。選べるモデルの一覧に高いモデルも出るが、利用者が決めたモデルから変えない。モデルが変わると記録した `--agent-model` とも合わなくなる）、OpenCode の task など。使えなければ自分で順に答える）。**まずサブエージェントを試す**。別の会話の起動（下の (1)）より先に。1つのサブエージェントに1つの組（batch-*.txt）を渡す。組の大きさの目安は、分割・HyDE・逆HyDE は 20〜40件、**判定は 5件前後**（判定の依頼は、長い固定の前置き（system_file）と、候補の制度の全文が入って長い）。依頼のファイルの場所と、3 の約束と、2 の書き方（`schema` の無い依頼の `{"text": …}` も）と、下の「ファイルの読み書き」だけを渡す（この手順書の全体や、声の一覧は渡さない）。組（batch-*.txt）は `agent-status --batch-size` を回すたびに作り直され、前の組は消える。答え済みの依頼は組に入らない
   - サブエージェントには、**system_file と依頼の prompt を最後まで読んでから答える**よう伝える（Grep などで一部だけを拾わない）。答えの報告に、読んだ system_file の名前と、答えた依頼の数を書かせる
   - **親（あなた）は、Wiki や原本の本文を読んだあとに、測定の依頼に自分で答えない。** Wiki を読んだ知識が答えに混ざり、規則 7 が守れなくなる。測定の依頼は、Wiki を読んでいないサブエージェントに渡す
   - サブエージェントが使えないとき（エージェントにその道具が無い、試して起動できなかった）：(1) 新しい会話（別のエージェントの起動。**起動する前に、そのエージェントが、初回の環境確認で認めたのと同じ契約・同じつなぎ先で動くかを確かめる**（別のアカウント、別の契約、別のモデルの提供元なら、声の送り先が増える。確かめられなければ (2) へ。送り先を増やしてよいかは、利用者に聞く）。例 `codex exec`、`claude -p` を、依頼の置き場所の README.md とこの 5.0.1 だけを読むよう指示して回す）に答えさせる。エージェントの中からの起動は、その囲い（サンドボックス）の通信の制限で失敗することがある（2026-11-28、Codex の中の codex exec が証明書のエラー）。失敗したら (2) へ。(2) それもできなければ、Wiki の本文を読む作業（正解の下書き、Wiki の手直し）より前に、自分で測定の依頼に**全部**答える（1件ずつ、渡された文だけで。数百件でも途中で終えない）。(3) すでに本文を読んでしまったら、止めて利用者に伝え、(1) を頼むか、自分が答えて作業記録とレポートに「Wiki を読んだエージェントが答えた（試運転）」と書くかを、利用者に決めてもらう。ファイルの名前や件数を見るだけ（`wiki-check` の出力、ファイルの一覧）は、本文を読んだことにしない
   - 判定の2回目（候補を広げる分）は、1回目の答えしだいで出ないこともある（0件でよい）
   - あとから出た依頼（判定の2回目など）は、新しいサブエージェントに渡すのがよい。同じサブエージェントに渡すときは、前に書いた答えに合わせないよう伝える
   - **ファイルの読み書き**：依頼も答えも UTF-8。エージェントのファイルを読む道具か、Node.js で読み書きする（Windows の Python などは既定の文字コードで化けることがある。使うなら encoding="utf-8" を明示する）。一時ファイルは依頼の置き場所の中（`<置き場所>/work/`）に置き、置き場所の外（/tmp、作業用のフォルダなど）に書かない。声から作った文が入るため
5. 全部書いたら、止まったのと同じコマンドを回し直す。形の違う答えがあれば、道具は依頼の `rejected` に理由を書いて、また止まる。その依頼だけ答え直す
6. 作業記録には、依頼の数、分けたサブエージェントの数、答えたエージェントとモデルを書く（声の中身は書かない）

- **再現性の約束**：埋め込みは手元で、量子化モデル（q8）は1件ずつ計算する（組み合わせで結果が変わるため。src/embed.ts）。分割と HyDE はファイルに固定する。エージェントのモデルは固定できないので、答え（依頼の置き場所）を残し、何が答えたか（`--agent-model`）を記録する。判定は揺れるので、`--rep` で繰り返した幅を報告する
- 正解はエージェントが付けた下書きで、基準ではない。確かめる対象を選ぶためのもの（③ で相談員が決める）
- API で回すとき（`vpg.api.config.json`）は、**送る前に**、試しに数件を回した実測から、本番の費用の見積もりと、利用者の決めた上限の残りを示し、回してよいかを聞く（大きな1回は、回し終わるまで止まらない）。回したあとは、各コマンドの最後に出る「費用の見積もり」と run.json の `llm.costUsd` で費用を確かめる。利用者の決めた上限を超えそうなら、止めて聞く。モデルを替えて費用を下げると測定の設定が変わるので、替えるかは利用者が決め、替えたら別の名前の設定で記録する
- `scripts/` のうち、この表に無いもの（hubness-eval、condition-probe、retrieval-ablation、judge-stability、split-stability など）は、試作の実験に使ったもの。手法の付録の材料として残すが、本番の流れでは使わない（配布物には入っていない）

### 道具の一覧（Wiki と記録）
道具は Node.js で動く。リポジトリの一番上で `npx tsx agent/tools/...`（または `npm run …`）として回す（guide/setup.md 1章）。`agent/` から `npx tsx tools/...` と回すと、引数の相対パスの基準がずれ、出力が `agent/data/` にできることがあるので、しない

| コマンド | すること |
|---|---|
| `npx tsx agent/tools/export-raw.ts` | 今の制度データ（`data/programs`）を原本として `policy_processed/` に書き出す（試作の最初だけ。書き出したら `source-license.ts` を回す） |
| `npx tsx agent/tools/wiki-from-example.ts` | 配られた見本の Wiki（`../../examples/*/`）を、この現場の Wiki の初版として写す。Wiki が空のときだけ動く（guide/procedures.md 4.0） |
| `npx tsx agent/tools/wiki-check.ts [--strict]` | Wiki の検証：型、引用が原本にあるか、リンク、要件の行の形。見本で配られなかった原本を引くページは「未検証」として別に数える（`--strict` でエラーにする） |
| `npx tsx agent/tools/wiki-index.ts` | `index.md` を作る |
| `npx tsx agent/tools/wiki-digest.ts --out agent/policy_wiki/.digest.md` | 制度のページの要点（単位・要件の行・対象外）を1つにまとめる。概念のページを書くとき、全体を見渡すのに使う |
| `npx tsx agent/tools/wiki-vocab.ts` | 場面・対象者・壁の名前の使われ方を数える（点検で名前のゆれをまとめる） |
| `npx tsx agent/tools/wiki-views.ts` | 人が読む一覧のページ（`policy_wiki/views/`）を作る。Wiki や台帳を変えたら回す |
| `npx tsx agent/tools/wiki-gaps.ts --out agent/policy_wiki/.gaps.md` | 不足の候補を機械的に抜き出す（台帳にまとめる前の材料） |
| `npx tsx agent/tools/source-license.ts` | 原本の利用条件を区分し（再配布可 / 引用のみ / 不明）、原本の冒頭に `区分` を書く。ドメインごとの条件は `source-licenses.json`（この現場の設定）。原本を足したら回す |
| `npx tsx agent/tools/history.ts save "<メモ>"` / `list` / `diff [<A> [<B>]]` / `restore <記録> <ファイル>` | ファイルの履歴（7章）。変わったファイルを写す／記録の一覧／2つの記録（または直前と今）の違い／ある記録の時点に戻す（戻す前に今を記録する）。声と、版の写しは写さない |
| `npx tsx agent/tools/wiki-snapshot.ts` | Wiki の版を固定し、`policy_wiki_snapshots/<日付>-<版の ID>/` に写しを置く。測定の層では、この写しと版の ID を使う |
| `npx tsx agent/tools/wiki-to-programs.ts --wiki agent/policy_wiki_snapshots/<版> --out data/local/programs-wiki-<版>` | 版の写しを、測定の道具が読む制度データ（programs/wiki.json、chunks.json、wiki-source.json＝版の写しの場所と ID）に書き出す（5.0 の 2） |

### 5.1 測定の道具を、API（手元やエンタープライズの LLM）に直接つなぐ（任意）
勧める形は、エージェントが依頼に答える形（5.0。提供者 `agent`）。件数が多くて、エンタープライズの API や手元の LLM のサーバーに一括で送りたいときだけ、ここを使う。そのときは、声が通る先がエージェントの環境とは別になるので、その先も初回の環境確認（guide/setup.md 4章）で確かめる。

測定の道具（`../../src/cli.ts`）の設定ファイル（`vpg.*.config.json`）で、工程ごとの `provider` に、`llm.providers` に書いた名前を指定する。Anthropic の API で回す設定の例は `vpg.api.config.json`。

```json
"llm": {
  "judge": { "provider": "local", "model": "<モデル名>", "maxTokens": 12000 },
  "providers": {
    "local": { "type": "openai-compatible", "baseURL": "http://localhost:11434/v1", "allowConfidential": true, "jsonMode": "json_schema" },
    "openai": { "type": "openai-compatible", "baseURL": "https://api.openai.com/v1", "apiKeyEnv": "OPENAI_API_KEY", "maxTokensField": "max_completion_tokens", "allowConfidential": false },
    "azure": { "type": "openai-compatible", "baseURL": "https://<名前>.openai.azure.com/openai/deployments/<配置名>", "apiKeyEnv": "AZURE_OPENAI_API_KEY", "apiKeyHeader": "api-key", "query": { "api-version": "<版>" }, "allowConfidential": true },
    "anthropic": { "allowConfidential": false }
  }
}
```
- `allowConfidential: true` にするのは、現場が基準を満たすと認めた環境だけ（SITE.md）。false の提供者に機密の声を送ろうとすると、道具が止める
- JSON の形の指定に対応していないサーバーでは、`jsonMode` を `json_object` か `none`（指示文で JSON を求め、前置きやコードの囲みを外して読む）にする
- OpenAI の新しいモデル（考えるモデルなど）は `max_tokens` を受け付けない。`"maxTokensField": "max_completion_tokens"` にする
- 呼び先と鍵は、初回の対話で利用者と決める（guide/setup.md 4.5）。大量の声の照合（guide/bulk.md）の呼び先は、bulk.config.json の `llm` に別に書く（4.6.2）
- 手元の LLM には、プロンプトのキャッシュとバッチ（`--batch`）が無い。費用は記録されない（単価の分からないモデル）
- 判定の一覧（約9.5万トークン）を一度に読めないモデルでは、`judge.catalog` が自動で短い一覧の方式に切り替わる。モデルを替えたら、ベンチマークで確かめる（guide/procedures.md 4.5）
- Bedrock・Vertex 経由の Claude は、まだ対応していない（docs/research-design.md 8.3）

### 5.2 分析の単位を固定する
- `npx tsx scripts/freeze-units.ts <analyze の出力> data/local/units/<名前>.json`：分割の結果（困りごと）を固定する
- `analyze ... --units data/local/units/<名前>.json`：固定した困りごとを使い、分割をやり直さない。比べる実行はすべて同じファイルを使う（guide/knowhow.md 6.3 の 5）
- `npx tsx scripts/funnel.ts --run <analyze の出力> --gold "data/local/funnel/<名前>/gold-*.json" [--k 3] [--voices <声のファイル>] [--vectors <Wiki のベクトル>]`：ふるい（guide/procedures.md 4.2）。正解はエージェントが Wiki を辿って付けたもの。探し手は、声そのまま（分ける前）・困りごとの文の素の検索（BM25、埋め込み）・逆HyDE・HyDE・橋・Wiki のベクトル（単位だけ／単位＋相談の例）。k は 3 と 5 も必ず見る（制度が 73件なら、上位10件は 14% にあたり甘い）。② 選ぶ（判定が正解を「合う」と選んだ割合と、組の一致）も出す
- `npx tsx scripts/check-sheet.ts --run <analyze の出力> --gold "data/local/funnel/<名前>/gold-*.json" [--n 15]`：③ 相談員が確かめる表（CSV。Excel で開ける）。判定と正解が食い違った組を優先して抜き取り、種類ごとの抽出率を残す。**声から作った文が入るので data/local の外に出さない**
  - 記入したら `npx tsx scripts/check-sheet.ts --score <記入した表.csv>`：種類ごとに、相談員の答えが判定と正解のどちらと一致したか
- 「合う」の基準は prompts/fit_criteria.md。判定（prompts/judge_v9.txt）と正解づけ（prompts/gold_brief.md）に同じ文が入っている

### 5.3 Wiki のベクトル（手元で作り、手元で探す）
声を Wiki に照らす入口。埋め込みは手元（AGENTS.md 規則 8）。API の鍵は要らない。
- `npx tsx agent/tools/wiki-embed.ts`：Wiki をチャンクに分けてベクトルにし、`policy_wiki_vectors/` に保存する。**Wiki を変えたら回す**（文が変わっていないチャンクは使い回す。全部作り直すと、この PC で約7分）
  - チャンクは3種類：**単位**（制度名・あらまし・支援の単位・その単位の要件。行政の言葉の側）、**相談の例**（制度のページの「こんな相談に対応」と、場面のページの「こんな言い方で相談される」の1行。場面の例は、その場面に対応する制度すべてに結びつける）、**対象外**（「対象外と、別の制度」の1行）
  - 版の写しを使うときは `--wiki agent/policy_wiki_snapshots/<版>`（保存先は自動で `agent/policy_wiki_vectors/<版>/`）。`META.json` に、モデルと Wiki の版（チャンクのハッシュ）を残す。測定の道具（funnel、d-clusters）は、run.json に残った Wiki の版から、このフォルダを探す。見つからなければ止まる
- `npx tsx agent/tools/wiki-search.ts "<困りごとの文>" [--k 10] [--kinds unit,example]`：合いそうな制度と、どのチャンクで当たったかを出す。`--file <jsonl（id, text）> --json` でまとめて探せる
  - **種類の意味を混ぜない**：`--kinds unit` は行政の言葉に直接当てる素の検索。`example` を足すと、エージェントが書いた話し言葉の例（逆HyDE に当たる）を橋にした検索になる。「検索では届かない」の証拠には unit だけを使う
  - 発見の層では、ここで出た候補を入口にして、ページを読んで確かめる（候補に出たことは「合う」の証拠ではない）
- `policy_wiki_vectors/` は作り直せるので、履歴（history.ts）には写さない
