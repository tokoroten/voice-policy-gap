// LLM の環境の技術の手がかりを集める（guide/setup.md 4.2）。値（鍵、URL の秘密、アカウント名）は表示しない。名前と「あるか」と「手元を指しているか」だけ。
// これは手がかりで、結論ではない。「学習に使われない契約か」は人が確かめる（setup.md 4.3）。結果を見て SITE.md の「環境」に書く
// このフォルダの外（ホームの ~/.claude/settings.json、~/.codex/config.toml、~/.config/opencode/）も読む。エージェントのつなぎ先とモデルは、そこにしか書かれていないため。
// 読むのは項目の名前・モデル名・「手元か、よく知られたクラウドか」だけで、鍵・URL の全体・知らないホストの名前は表示しない。外を読みたくない現場は --no-home
// usage: npx tsx scripts/env-check.ts [--config vpg.config.json]（設定は複数並べてよい） [--bulk-config agent/bulk.config.json（既定。無ければ一番上の bulk.config.json）] [--check-keys anthropic|openai|gemini|openrouter]（その会社にだけ鍵を送り、通るかを確かめる。会社ごとに利用者に断ってから。複数なら繰り返す） [--no-home]
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { netPlace } from "../src/netPlace.ts";

const { values: o } = parseArgs({ options: { config: { type: "string", multiple: true }, "no-home": { type: "boolean" }, "bulk-config": { type: "string", multiple: true }, "check-keys": { type: "string", multiple: true } } });
// --no-home のときは、ホームの設定を読まない（存在しない場所を指す）
const H = o["no-home"] ? join(process.cwd(), ".no-home") : homedir();
// よく知られたクラウドの入口（名前を出してよいもの）。ほかのホストは、組織の中継の名前などが出ないよう伏せる
const KNOWN_CLOUDS: [string, string][] = [["openai.azure.com", "Azure OpenAI"], ["cognitiveservices.azure.com", "Azure AI"], ["services.ai.azure.com", "Azure AI Foundry"], ["amazonaws.com", "AWS"], ["googleapis.com", "Google Cloud"], ["anthropic.com", "Anthropic"], ["openai.com", "OpenAI"]];
const isLocal = (u?: string) => {
  if (!u) return "－";
  try {
    const h = new URL(u).hostname;
    const place = netPlace(u);
    if (place === "this-pc") return "この PC の中";
    if (place === "lan") return "組織内の別の機器（この PC の外。声を送るなら、送り先として利用者の確認が要る）";
    const known = KNOWN_CLOUDS.find(([d]) => h === d || h.endsWith(`.${d}`));
    return known ? `外（${known[1]}）` : "外（組織の中継か、ほかのサービス。接続先のホスト名は表示しない）";
  } catch { return "形が読めない"; }
};
const has = (k: string) => (process.env[k] !== undefined && process.env[k] !== "" ? "あり" : "なし");
const ver = (cmd: string) => { try { return execFileSync(cmd, ["--version"], { encoding: "utf-8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"], shell: process.platform === "win32" }).trim().split("\n")[0]; } catch { return "見つからない"; } };
const line = (k: string, v: string) => console.log(`  ${k.padEnd(28)} ${v}`);

// 作業のフォルダが、クラウドと同期されるフォルダや、ネットワークの場所の下にないか（声や途中のファイルが、気づかずに外に上がる）
console.log("■ 作業のフォルダ");
{
  const here = process.cwd();
  const sync = [["OneDrive", /onedrive/i], ["Dropbox", /dropbox/i], ["Google ドライブ", /google ?drive|googledrive|マイドライブ|my drive/i], ["iCloud", /icloud/i], ["Box", /[\\/]box[\\/]/i]] as const;
  const hit = sync.filter(([, re]) => re.test(here)).map(([n]) => n);
  const net = /^\\\\|^\/\/|^\/(mnt|media|Volumes)\//.test(here);
  if (hit.length) line("場所", `同期されるフォルダの下（${hit.join("、")}）。声を置く前に、ここでよいかを利用者に確かめる（guide/setup.md 1章）`);
  else if (net) line("場所", "ネットワークの場所か、外付けのディスクの下。声を置く前に、ここでよいかを利用者に確かめる（guide/setup.md 1章）");
  else line("場所", "同期フォルダの名前は見当たらない（フォルダの名前で見ただけ。同期の設定までは見ていない）");
}

console.log("\n■ エージェント");
for (const c of ["claude", "codex", "opencode"]) line(c, ver(c) ?? "");

console.log("\n■ Claude Code のつなぎ先（環境変数は「あるか」だけ）");
for (const k of ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) line(k, has(k));
if (process.env.ANTHROPIC_BASE_URL) line("ANTHROPIC_BASE_URL の先", isLocal(process.env.ANTHROPIC_BASE_URL));
const cs = join(H, ".claude", "settings.json");
if (existsSync(cs)) {
  try {
    const j = JSON.parse(readFileSync(cs, "utf-8")) as { env?: Record<string, string>; apiKeyHelper?: string };
    line("settings.json の env の項目", Object.keys(j.env ?? {}).join(", ") || "なし");
    line("settings.json の apiKeyHelper", j.apiKeyHelper ? "あり" : "なし");
    line("settings.json の model", (j as { model?: string }).model ?? "書かれていない（/model で選んだものか、既定）");
    for (const k of ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "ANTHROPIC_BASE_URL"]) if (j.env?.[k]) line(`settings の ${k}`, k === "ANTHROPIC_BASE_URL" ? isLocal(j.env[k]) : "あり");
  } catch { line("settings.json", "読めない"); }
} else line("settings.json", o["no-home"] ? "読んでいない（--no-home）" : "なし");

console.log("\n■ Codex のつなぎ先");
const ct = join(H, ".codex", "config.toml");
if (existsSync(ct)) {
  const t = readFileSync(ct, "utf-8");
  line("model_provider", t.match(/^\s*model_provider\s*=\s*"([^"]+)"/m)?.[1] ?? "既定（OpenAI）");
  line("model（既定のモデル）", t.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1] ?? "書かれていない（起動の -m か、Codex の既定）");
  const urls = [...t.matchAll(/^\s*base_url\s*=\s*"([^"]+)"/gm)].map((m) => isLocal(m[1]));
  line("[model_providers] の base_url", urls.length ? urls.join(", ") : "なし");
} else line("config.toml", o["no-home"] ? "読んでいない（--no-home）" : "なし");
for (const k of ["OPENAI_BASE_URL", "OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT", "AZURE_RESOURCE_NAME"]) line(k, has(k));

console.log("\n■ OpenCode のつなぎ先");
for (const f of [join(H, ".config", "opencode", "opencode.json"), join(H, ".config", "opencode", "opencode.jsonc"), "opencode.json", "opencode.jsonc"]) {
  if (!existsSync(f)) continue;
  try {
    const j = JSON.parse(readFileSync(f, "utf-8").replace(/^\s*\/\/.*$/gm, "")) as { providers?: Record<string, { settings?: { baseURL?: string } }>; provider?: Record<string, { options?: { baseURL?: string } }>; model?: string };
    const ps = { ...(j.providers ?? {}), ...(j.provider ?? {}) } as Record<string, { settings?: { baseURL?: string }; options?: { baseURL?: string } }>;
    line(f.startsWith(H) ? "全体の設定" : "このフォルダの設定", Object.entries(ps).map(([id, p]) => `${id}（${isLocal(p.settings?.baseURL ?? p.options?.baseURL)}）`).join(", ") || "提供者の設定なし");
    if (j.model) line("  model", j.model);
  } catch { line(f, "読めない"); }
}
for (const k of ["AWS_PROFILE", "AWS_BEARER_TOKEN_BEDROCK", "GOOGLE_CLOUD_PROJECT", "OLLAMA_HOST"]) line(k, has(k));

console.log("\n■ 手元の LLM のサーバー");
const probe = async (name: string, url: string) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(2000) }); line(name, r.ok ? "動いている" : `応答 ${r.status}`); } catch { line(name, "動いていない"); } };
await probe("Ollama（11434）", "http://127.0.0.1:11434/api/tags");
await probe("LM Studio（1234）", "http://127.0.0.1:1234/v1/models");
await probe("vLLM など（8000）", "http://127.0.0.1:8000/v1/models");

console.log("\n■ 測定の道具（vpg の設定）");
const all = readdirSync(".").filter((f) => /^vpg\..*config\.json$/.test(f));
const cfgs = o.config ?? all.filter((f) => f === "vpg.config.json");
if (!o.config && all.length > cfgs.length) line("ほかの設定", `${all.length - cfgs.length}件（見るときは --config <ファイル>）`);
for (const f of cfgs) {
  try {
    const j = JSON.parse(readFileSync(f, "utf-8")) as { llm?: Record<string, unknown> & { providers?: Record<string, { type?: string; baseURL?: string; allowConfidential?: boolean }> }; embedding?: { model: string; dtype: string } };
    const stages = Object.entries(j.llm ?? {}).filter(([, v]) => v && typeof v === "object" && "provider" in (v as object)).map(([k, v]) => `${k}=${(v as { provider: string }).provider}`);
    const provs = Object.entries(j.llm?.providers ?? {}).map(([id, p]) => `${id}（${p.type ?? "anthropic"}、${p.type === "agent" ? "この一式を開いたエージェントが答える（声はエージェントの環境だけを通る）" : p.baseURL ? isLocal(p.baseURL) : "既定の先"}、機密 ${p.allowConfidential ? "可" : "不可"}）`);
    console.log(`  ${f}`);
    line("  段階ごとの提供者", stages.join(", ") || "－");
    line("  提供者", provs.join(", ") || "－");
    line("  埋め込み", j.embedding ? `${j.embedding.model}（${j.embedding.dtype}、手元で計算）` : "－");
  } catch { line(f, "読めない"); }
}
const envKeys = existsSync(".env") ? readFileSync(".env", "utf-8").split(/\r?\n/).map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=/)?.[1]).filter((k): k is string => !!k) : [];
line(".env", existsSync(".env") ? `あり（項目: ${envKeys.join(", ")}。値は表示しない）` : "なし");
// 測定の道具（src/cli.ts）は .env を読み、ANTHROPIC_API_KEY が無ければ CLAUDE_API_KEY を同じ鍵として使う。上の「Claude Code のつなぎ先」の ANTHROPIC_API_KEY（エージェント自身の環境変数）とは別
const toolKey = ["ANTHROPIC_API_KEY", "CLAUDE_API_KEY"].find((k) => envKeys.includes(k) || has(k) === "あり");
line("測定の道具の Anthropic の鍵", toolKey ? `あり（${toolKey}）` : "なし（Anthropic の API を使う工程は動かない）");

// ---- API の鍵と呼び先（guide/setup.md 4.5。初回の対話で、利用者と、どの呼び先を使うかを決める材料） ----
console.log("\n■ API の鍵（.env と環境変数。名前と「あるか」だけ。値は表示しない）");
const inEnv = (k: string) => envKeys.includes(k) || has(k) === "あり";
const KNOWN_KEYS: [string, string][] = [
  ["ANTHROPIC_API_KEY", "Anthropic"], ["CLAUDE_API_KEY", "Anthropic（ANTHROPIC_API_KEY の別名）"], ["OPENAI_API_KEY", "OpenAI"],
  ["AZURE_OPENAI_API_KEY", "Azure OpenAI"], ["GEMINI_API_KEY", "Google Gemini"], ["GOOGLE_API_KEY", "Google"], ["OPENROUTER_API_KEY", "OpenRouter"],
];
for (const [k, who] of KNOWN_KEYS) line(k, inEnv(k) ? `あり（${who}）` : "なし");
const otherKeys = envKeys.filter((k) => /(_API_KEY|_TOKEN|_SECRET)$/.test(k) && !KNOWN_KEYS.some(([n]) => n === k));
if (otherKeys.length) line("ほかの鍵らしい項目（.env）", otherKeys.join(", "));
// 大量の声の照合の設定（bulk.config.json）の呼び先と、その鍵があるか
// 道具（agent/tools/bulk-lib.ts）と同じ順で探す：agent/bulk.config.json、無ければ一番上の bulk.config.json
const defaultBulk = ["agent/bulk.config.json", "bulk.config.json"].find((f) => existsSync(f));
for (const f of o["bulk-config"] ?? (defaultBulk ? [defaultBulk] : [])) {
  try {
    const l = (JSON.parse(readFileSync(f, "utf-8")) as { llm?: { provider?: string; baseURL?: string; apiKeyEnv?: string; contextTokens?: number } }).llm ?? {};
    const p = l.provider ?? "anthropic";
    const keyName = l.apiKeyEnv ?? (p === "anthropic" ? (toolKey ?? "ANTHROPIC_API_KEY") : p === "openai" ? "OPENAI_API_KEY" : p === "openrouter" ? "OPENROUTER_API_KEY" : undefined);
    line(`${f} の呼び先`, `${p}${l.baseURL ? `（${isLocal(l.baseURL)}）` : ""}。鍵 ${keyName ? `${keyName}：${inEnv(keyName) ? "あり" : "なし（.env に書く）"}` : "使わない設定"}`);
    // 手元の LLM：入口が動いているかと、あるモデル（鍵は送らない。自分の機械の中だけ）
    if (p === "local") {
      const base = (l.baseURL ?? "http://localhost:11434/v1").replace(/\/$/, "");
      if (!l.contextTokens) line("  文脈の長さ", "設定 llm.contextTokens が無い（書かないと道具が止まる。guide/bulk.md 4.6.2）");
      // この PC の外の入口には、確かめのためでも問い合わせない（送り先として利用者が認める前）
      if (netPlace(base) !== "this-pc") { line("  手元の LLM の入口", `この PC の外（${isLocal(base)}）。利用者に確かめるまで問い合わせない`); continue; }
      try {
        const r = await fetch(base + "/models", { signal: AbortSignal.timeout(5000) });
        const ids = r.ok ? (((await r.json()) as { data?: { id: string }[] }).data ?? []).map((m) => m.id) : [];
        line("  手元の LLM の入口", r.ok ? `動いている。モデル ${ids.length ? ids.slice(0, 10).join(", ") : "なし"}` : `応答 HTTP ${r.status}`);
      } catch { line("  手元の LLM の入口", `繋がらない（${base}。Ollama なら ollama serve）`); }
    }
  } catch { line(f, "読めない"); }
}
// --check-keys：鍵が通るかを、各社のモデルの一覧の窓口（無料）で確かめる。鍵をその会社に送るので、利用者に断ってから回す
if (o["check-keys"]) {
  console.log("\n■ 鍵が通るか（モデルの一覧の窓口。料金はかからない。応答の中身は表示しない）");
  if (existsSync(".env")) process.loadEnvFile(".env");
  const val = (k: string) => process.env[k];
  const tryKey = async (name: string, url: string, headers: Record<string, string>) => {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
      line(name, r.ok ? "通った" : r.status === 401 || r.status === 403 ? `通らない（HTTP ${r.status}。鍵が違うか、権限が無い）` : `応答 HTTP ${r.status}`);
    } catch { line(name, "つながらない（ネットか、入口の URL）"); }
  };
  // 利用者が名指しした会社にだけ、鍵を送る（ほかの会社の鍵は、あっても送らない）
  const ask = new Set(o["check-keys"]!.flatMap((x) => x.split(",")).map((x) => x.trim().toLowerCase()).filter(Boolean));
  const bad = [...ask].filter((x) => !["anthropic", "openai", "gemini", "openrouter", "azure"].includes(x));
  if (bad.length) throw new Error(`--check-keys の会社の名前が分かりません: ${bad.join(", ")}（anthropic / openai / gemini / openrouter / azure）`);
  const ak = val("ANTHROPIC_API_KEY") ?? val("CLAUDE_API_KEY");
  const probe = async (id: string, key: string | undefined, name: string, url: string, headers: (k: string) => Record<string, string>) => {
    if (!ask.has(id)) return;
    if (!key) { line(name, "鍵が .env に無い"); return; }
    await tryKey(name, url, headers(key));
  };
  await probe("anthropic", ak, "Anthropic", "https://api.anthropic.com/v1/models", (k) => ({ "x-api-key": k, "anthropic-version": "2023-06-01" }));
  await probe("openai", val("OPENAI_API_KEY"), "OpenAI", "https://api.openai.com/v1/models", (k) => ({ authorization: `Bearer ${k}` }));
  await probe("gemini", val("GEMINI_API_KEY"), "Google Gemini（OpenAI 互換の入口）", "https://generativelanguage.googleapis.com/v1beta/openai/models", (k) => ({ authorization: `Bearer ${k}` }));
  await probe("openrouter", val("OPENROUTER_API_KEY"), "OpenRouter", "https://openrouter.ai/api/v1/key", (k) => ({ authorization: `Bearer ${k}` }));
  if (ask.has("azure")) line("Azure OpenAI", "入口が現場ごとに違うので、ここでは確かめない（設定の baseURL で短い呼び出しをして確かめる）");
  const KEY_OWNER: Record<string, string> = { ANTHROPIC_API_KEY: "anthropic", CLAUDE_API_KEY: "anthropic", OPENAI_API_KEY: "openai", AZURE_OPENAI_API_KEY: "azure", GEMINI_API_KEY: "gemini", GOOGLE_API_KEY: "gemini", OPENROUTER_API_KEY: "openrouter" };
  const others = KNOWN_KEYS.filter(([k]) => inEnv(k) && !ask.has(KEY_OWNER[k]!)).map(([k]) => k);
  if (others.length) line("送らなかった鍵", `${[...new Set(others)].join("、")}（名指ししていないので、確かめていない）`);
}

console.log("\n■ 次にすること（guide/setup.md 4.3・4.4）");
console.log("  これは技術の手がかりだけ。分類（手元／エンタープライズの候補／契約の種類しだい／不明）を決め、");
console.log("  学習に使われない契約かを人が確かめてから、SITE.md の「環境」に、確かめた人・根拠・日付と一緒に書く。");
console.log("  手元の LLM なら、ネットを切って短い作業が動くかも試す（いちばん強い証拠）");
console.log("  API の鍵と呼び先は、利用者と決めて SITE.md の「API の鍵と呼び先」に書く（guide/setup.md 4.5）。鍵が通るかは、使う会社を利用者に断ってから --check-keys <会社> で確かめる（ほかの会社には送らない）");
