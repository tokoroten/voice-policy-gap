# AGENTS.md — 入口

このフォルダ（リポジトリの一番上。`README.md` と `package.json` がある場所）を開いて作業します。コマンドも、このフォルダで回します。

**何かを読んだり回したりする前に、手順書の本体 [agent/AGENTS.md](agent/AGENTS.md) を読み、それに従ってください。**
- 初回（`agent/history/journal/` に日付の作業記録が無い、または `agent/SITE.md` の「環境」の欄が空）なら、[agent/guide/setup.md](agent/guide/setup.md)（初回の環境確認）から始めます
- 利用者への回答は、日本語で書きます

## 本体を読む前でも守ること
- 本体を読み、初回の環境確認を終え、利用者の許可を得るまでは、声（相談、投稿、自由記述など）のファイルを開かない。そのあとも、声を扱う決まり（本体の規則 4・9・10）に従う
- 声を、現場が認めた LLM の環境（agent/SITE.md）の外に送らない。報告に、声の原文も一件ずつの言い換えも載せない
- 声と、声から作ったものは、`data/local/` と `agent/voice_*/` にだけ置く。Git に入れない、公開しない
- `.env` の中身（API の鍵）を読まない・表示しない。利用者に、鍵をチャットに貼ってもらわない
- ソフトを入れること（Node.js、`npm ci`、埋め込みのモデルの取得）、外への送信、公開、削除は、利用者に聞いてから行う

## パスの読み方
- 手順書の中の `guide/…`、`tools/…`、`SITE.md`、`policy_*/`、`voice_*/`、`history/` は、`agent/` からの位置です（例：`guide/setup.md` は `agent/guide/setup.md`）
- `npm run …`、`npx tsx …`、`data/…`、`src/…`、`scripts/…` は、このフォルダからの位置です
- skill（レポートづくり `vpg-report`）は、このフォルダの `.agents/skills/` と `.claude/skills/` にあります
