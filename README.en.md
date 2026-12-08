# voice-policy-gap

**A toolkit for measuring the gap between people's voices and policy documents**　｜　[日本語](README.md)

This toolkit compares "voices" (consultation records, posts about everyday troubles) with policy documents (programs, strategies, guides to help lines) to find where they do not meet. An AI coding agent (Claude Code, Codex, OpenCode, ...) does the work by following the playbook in `agent/`; the numbers come from fixed, reproducible tools.

It separates two kinds of gaps:

- **Linguistic gap**: the document that answers a voice exists, but the voice's own words do not reach it by search. Rewriting (HyDE / reverse HyDE) can bridge it.
- **Content gap**: even after rewriting and reading the documents in full, nothing answers the voice. These are candidates for new or extended policy.

> Status: prototype (v0.2). Judgments are made by LLMs; have people in the field spot-check them before using the results in a report.

**Note:** the playbook, prompts and tool messages are written in Japanese, and the example policy wiki covers Japanese national programs. The method itself is language-independent.

## Getting started

You only need to do three things. You do not need to type any commands.

1. **Unzip the package.** Put it somewhere your organization allows consultation records to be kept and that is not synced to the cloud (for example, a new folder directly under the C drive). On Windows, Documents and Desktop are often synced to OneDrive, so voices placed there would also be uploaded. If you want to use a synced or shared folder, check your organization's rules first (the agent also checks this at first use).
2. **Open this folder with an AI agent.** Use an agent your organization has approved (Claude Code, Codex, and so on). In a desktop app or the VS Code extension, choose "Open folder" and select this folder (the one where you can see `README.md`). If you can only use an agent that runs in a terminal, ask your IT staff to set it up to start in this folder. If no agent is installed yet, ask your IT staff which one you may use and how to install it.
3. **Ask it to "run the first-time environment check".** The agent follows the playbook, checks whether the tools it needs (such as Node.js) are present, and installs them if not. It always asks you before installing software or sending anything outside.

The agent will mainly ask you about the following. If you do not know, answer "I don't know; I'll check with the person in charge". The agent stops there and continues after you have checked.
- Whether software (Node.js, the tool packages, the embedding model) may be installed on this PC
- Which AI service your organization has a contract with, and whether that contract allows consultation records to be sent (whether inputs are excluded from training)
- A spending limit (only when sending voices to an AI service in bulk)

The agent looks up the technical details itself (the Node.js version, the tool packages, model names, prices, and the cost estimate).

- **Real consultation records are not handled under a personal contract.** If your organization's contract (one that excludes inputs from training) cannot be confirmed, or you are using a personal AI account, the agent only tries public data or made-up voices. Checking with whoever handles contracts before you start saves effort.
- **"Allow this command?" prompts**: before running a command, the agent may show a prompt (often in English) asking for permission. You do not need to understand its contents. Allow it if the agent has just explained that step in plain language; if something appears that was not explained, do not allow it, and ask "what does this do?". Your IT staff can set the permissions up in advance if you prefer. It also fills in the site settings (`agent/SITE.md`) together with you.

### Handing over voices and documents

After the environment check, hand over the documents to compare against and the voices, and ask the agent to "analyze the voices".

| | Compare with a policy wiki (tens to hundreds of voices) | Compare many voices with a few documents (thousands of voices or more) |
|---|---|---|
| Policy side | Put **copies** of the policy materials in `agent/policy_unprocessed/`. You can also start from the example (`examples/`) | Tell the agent where you put **copies** of the documents |
| Voices | Put a **copy** of the voice file in `agent/voice_unprocessed/` | Tell the agent where you put a **copy** of the voice file |
| Results | The checked, final report arrives in `agent/voice_result/` | Same |

- Tell the agent how many voices you have and what the documents are, and it will suggest which way to use. Excel sheets and PDFs are fine as they are (the agent converts them, copies them under `data/local/`, and writes the settings).
- Do not move your original files; hand over copies. After matching, the agent moves the voices to `agent/voice_processed/`.
- Embeddings are computed locally (bge-m3; the first run downloads a model of about 560MB from Hugging Face; voices are not sent out).
- Matching against the policy wiki is done by the agent you opened, answering requests written by the tools, so no API key is needed. Large numbers of voices go through an AI service's API: Anthropic (default; Message Batches), OpenAI (Batch API), OpenRouter, a local LLM, or an OpenAI-compatible endpoint (Azure OpenAI, Google Gemini, and others). The key goes into `.env`, never into the chat (the agent tells you where and how to write it). Costs are estimated from a small trial run before the full run.

## What it does

| Mode | When to use | Playbook |
|---|---|---|
| **Match against a policy wiki** | Tens to hundreds of voices; many programs to check against (national or local programs, service menus) | `agent/guide/procedures.md` 4.2, `agent/guide/tools.md` 5.0 |
| **Per-voice matching** (recommended) | Thousands to hundreds of thousands of voices; a few long documents (policy plans, guides, teaching material, terms and rules) | `agent/guide/bulk.md` 4.7 |
| **Cluster matching** | Same as above, for a quick overview (small groups of voices tend to be buried inside clusters) | `agent/guide/bulk.md` 4.6 |

- **Policy wiki**: source documents are rewritten into typed pages (target, requirements, support, exclusions, where to ask), each claim backed by a verbatim quote. The wiki is the single source of truth; search indexes are built from it.
- **Per-voice matching**: every voice is judged against the full text of every document (answered / partly / not answered). Only the voices no document answers are grouped into topics. Topics carry inclusion and exclusion criteria, are assigned to all voices, selected by support and coverage, and then checked for purity and for whether each summary claim is supported by its cited voices.
- **Small voices are kept on purpose**: issues raised by many people get noticed anyway; what policies miss are the voices that a count threshold drops at every step. Voices left out of the main topics are re-grouped into small topics with a low threshold, and whatever still remains is re-checked one by one and ranked by an estimated importance (severity, urgency, depth of the gap, specificity) — never by count (`agent/guide/bulk.md` 4.7.5).
- **Reporting**: numbers are split into three layers — (1) *reach*: does the right document come up in search, (2) *select*: does the judge pick it, (3) *correct*: do people agree — and claims are made at the layer that can be reproduced (`docs/research-design.md`).

## How voices meet policy

Each side is first shaped into a form that is easy to compare, and then the two sides are brought together along three paths.

```mermaid
flowchart TB
  V0["Voices<br/>(consultations, posts, free-text answers)"]
  V1["Concerns<br/>(1–3 per voice, paraphrased — never the person's own words)"]
  V2["Clusters<br/>(similar concerns grouped by embeddings)"]
  VH["Imagined policy text<br/>(HyDE: written from a concern; administrative language)"]
  PH["Imagined voices<br/>(reverse HyDE: written from policy only, no voices used; everyday language)"]
  P1["Policy side<br/>policy wiki (many programs) / document items (a few documents)"]
  V0 --> V1
  V1 --> V2
  V1 -. "HyDE" .-> VH
  P1 -. "reverse HyDE" .-> PH
  V1 == "1. Direct: one by one" ==> P1
  VH -- "2. HyDE match: administrative ↔ administrative" --> P1
  PH -- "2. Reverse HyDE search: everyday ↔ everyday" --> V1
  V2 == "3. Cluster by cluster" ==> P1
  classDef voice fill:#fff4d6,stroke:#b08a2e,color:#222
  classDef policy fill:#dcecff,stroke:#3d6fa8,color:#222
  classDef made fill:#ffffff,stroke:#888,stroke-dasharray:4 3,color:#222
  class V0,V1,V2 voice
  class P1 policy
  class VH,PH made
```

| Path | What is compared | Strength | Weakness | Playbook |
|---|---|---|---|---|
| 1. Direct | concern ↔ wiki page / document item | Finest grain; small voices are not lost | Cost grows with the number of voices; plain search misses when the wording differs | `agent/guide/bulk.md` 4.7, `agent/guide/procedures.md` 4.2 |
| 2. HyDE / reverse HyDE | imagined policy text ↔ policy; concern ↔ imagined voices | Bridges the vocabulary gap, and measures how much rewriting closes (the linguistic gap) | A search-stage aid; whether a match really fits is judged separately | `agent/guide/procedures.md` 4.2, `agent/guide/bulk.md` 4.6.6 |
| 3. Clusters | cluster ↔ documents | Cheap; gives a quick map of the whole | Small groups of voices are buried inside clusters | `agent/guide/bulk.md` 4.6 |

- On the policy side, many programs are organized into a wiki (target, requirements, support, where to ask); a few documents are split into paragraph items.
- Per-voice matching (4.7) uses path 1, and groups into topics only the concerns that no document answers. Voices left out of the topics are re-grouped into small topics, and whatever still remains is re-checked one by one. Use it together with the cluster map from path 3.

## Layout

### Places you use

| Place | What you do there |
|---|---|
| `agent/policy_unprocessed/` | Put copies of policy materials |
| `agent/voice_unprocessed/` | Put copies of voice files |
| `agent/voice_result/` | Receive the checked, final reports (topic summaries and counts only; no individual voices or paraphrases of them; rows with few voices are suppressed) |

These three places are all you normally touch. The following are used only when the agent points you to them.
- `.env`: only when running through an AI service's API, write the key here (the agent creates the empty file and tells you how to open it; never paste the key into the chat)
- The sheet for counsellors to fill in: the agent tells you where it is (inside `data/local/`). It contains text derived from voices, so do not send it by email or put it in a shared folder; open and fill it in on this PC
- `data/local/`: where intermediate files made from voices are kept, written by the agent and the tools. You do not need to open it, but do not delete it

Everything else is used by the agent, and you can leave it alone.

### Places the agent uses (you can leave them alone)

| Place | Contents |
|---|---|
| `AGENTS.md`, `CLAUDE.md` | Entry points for agents; they send the agent to the playbook `agent/AGENTS.md` |
| `agent/AGENTS.md`, `agent/guide/` | The playbook (the core read every time, and task-specific procedures) |
| `agent/SITE.md` | Site settings (scope, voices and their terms of use, environment, contracts). Created at first use from `agent/SITE.example.md`. Not tracked by Git |
| `agent/policy_processed/` | Ingested policy source documents (what wiki quotes are checked against; do not edit) |
| `agent/policy_wiki/`, `agent/policy_research/`, `agent/policy_requests.md` | The policy wiki, research notes for the ledger, and the ledger of missing items |
| `agent/policy_wiki_snapshots/`, `agent/policy_wiki_vectors/` | Wiki versions used for measurement, and their vectors |
| `agent/voice_processed/` | Voices that have been matched (input files; the agent moves them here after matching) |
| `agent/history/` | The work log (`journal/`, readable by people) and file history copies for rollback (`versions/`) |
| `agent/tools/`, `src/`, `scripts/` | Tools |
| `.agents/skills/`, `.claude/skills/` | Skills (`vpg-report`, for reports aimed at government). Same contents; different agents read different locations |
| `vpg.config.json` | Measurement settings (default; the agent you opened answers the LLM requests) |
| `vpg.api.config.json` | Measurement settings for running the LLM steps through an API |
| `config/` | Parts read by the measurement settings (personas for reverse HyDE, and so on). `config/legacy/vpg.v0.config.json` holds the prototype's first settings (only for tests and comparisons) |
| `prompts/` | Instructions for the measurement layer (the fit criteria `fit_criteria.md` are shared by judging and gold labelling) |
| `data/work/`, `data/external/` | Search indexes built from policy (rebuildable) and external data with terms of use (local only). Neither is tracked by Git |
| `docs/` | Design (`design.md`, `wiki-design.md`), research design (`research-design.md`), and a study of how to make AI serve front-line work (`kami.md`) |
| `examples/` | Example: the national policy wiki built in the prototype (73 programs across welfare, labour, health, childcare, education and law) |
| `test/`, `MANIFEST.json`, `.github/` | Tests (`npm test`), the list of files with hashes (to check that the package you received is complete), and the setting that runs the tests on GitHub |

## Handling voices

- Voices and anything made from them (summaries, embeddings, judgments) are not put in this repository (`.gitignore` excludes them). Spreadsheet files (`.csv`, `.xlsx`, and so on) and line-delimited JSON (`.jsonl`) are excluded from Git wherever they are placed (including inside `examples/`).
- Inside this folder, the tools write anything containing voices only under `data/local/` (final reports go to `agent/voice_result/`). Outside this folder, they write only to places registered in `data/local/private-dirs.txt` as approved by your organization (the agent registers a place only after checking with you).
- Policy source documents (`agent/policy_unprocessed/`, `agent/policy_processed/`) and history copies (`agent/history/versions/`) are also excluded from Git by default. Track only source documents whose terms allow publication.
- Site settings (`agent/SITE.md`, `agent/bulk.config.json`) and the dated work-log files in `agent/history/journal/` record contracts and the names of people who checked things, so they are not tracked by Git. When handing the work over to someone else, copy them to a shared place your organization approves.
- Voices go only to AI environments the site has approved (an enterprise environment whose contract excludes inputs from training, or a local LLM) (`agent/AGENTS.md` rule 9, `docs/research-design.md` chapter 8).
- Reports carry only topic summaries drawn from many voices, and counts. They never include the original voices or one-by-one paraphrases. Small topics and rare circumstances are suppressed.
- If you zip up this working folder and pass it on, `.gitignore` does not apply. To give the package to another site, pass on the original distribution (the ZIP or a release of the repository), not your working folder.

## Acknowledgements

- HyDE (Gao et al., 2022) and reverse HyDE (generating likely questions from documents)
- Topic discovery and summarization draw on TopicGPT, LLooM, GoalEx, TnT-LLM, Google Jigsaw's Sensemaker, and divcon (`agent/guide/bulk.md` 4.7.1)
- The policy wiki follows the idea of an LLM-maintained wiki (`docs/wiki-design.md`)

## Support

Developed with the support of [OVA](https://ova-japan.org/), a specified nonprofit corporation in Japan, as part of its joint research project "[Can data capture the gap between people's voices and policy?](https://ova-japan.org/?p=10378)" (Japanese).

## License

[MIT](LICENSE) for the code and the playbook. The source documents under `examples/*/policy_processed/` are copies of documents published by their issuers and are not covered by the MIT License; each file states its source and terms of use at the top.
