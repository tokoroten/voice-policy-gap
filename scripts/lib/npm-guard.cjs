// npm run で道具を回したとき、道具の引数が npm に取られていないかを確かめる（package.json の scripts から --require で読む）。
// Windows PowerShell の npm（npm.ps1）は「--」を取り除くので、`npm run x -- --wiki <版>` の --wiki などが npm の設定として
// 吸い込まれ（環境変数 npm_config_wiki など）、道具には届かない。--no-home のように、届かないと黙って違う動きになる引数もあるので、ここで止める。
// 2026-11-28 の受け入れ試験（Codex、PowerShell）で、env-check の --no-home が落ちてホームの設定を読んだ。
"use strict";
// 道具の引数の名前（test/scripts.test.ts が、道具の parseArgs と食い違っていないかを確かめる）。npm 自身の設定と同じ名前（force、json、help）は入れない
const OPTIONS = [
  "agent-model", "agent-queue", "aggregate-only", "banner", "bulk", "final", "min-count", "overwrite", "batch", "batch-size", "boot", "bulk-config", "cache-private", "cache-shared", "check-keys", "chunks", "config",
  "d-clusters", "dir", "dry-run", "effort", "from", "encoding", "file", "funnel", "gold", "html", "hyde", "hyde-combine", "hyde-count", "hyde-mode", "id-col", "id-only", "index",
  "k", "kinds", "license", "limit", "min", "model", "n", "per", "format", "screen", "no-example", "no-home", "no-publish", "no-split", "no-wiki-vectors", "only", "out", "programs",
  "publish", "quiet", "rep", "run", "score", "search-only", "seed", "sensitivity", "show", "sim", "skip-checks", "split", "strict", "text",
  "text-col", "top", "topic-col", "units", "vectors", "voices", "wiki", "zip",
];
if (process.env.npm_lifecycle_event) {
  const env = (name) => process.env["npm_config_" + name.replace(/-/g, "_")];
  const lost = OPTIONS.filter((o) => env(o) !== undefined || (o.startsWith("no-") && env(o.slice(3)) !== undefined));
  if (lost.length) {
    console.error(
      `止めました: 引数 ${lost.map((o) => "--" + o).join(" ")} が、道具に届かず npm に取られています。\n` +
        "Windows PowerShell の npm は「--」を取り除きます。npm の代わりに npm.cmd を使ってください（例 npm.cmd run wiki:embed -- --wiki <版>）。\n" +
        "Git Bash・コマンドプロンプト・macOS・Linux では、npm run <名前> -- <引数> のままでよい。",
    );
    process.exit(2);
  }
}
module.exports = { OPTIONS };
