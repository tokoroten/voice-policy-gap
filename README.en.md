# voice-policy-gap

**A toolkit for measuring the gap between people's voices and policy documents**　｜　[日本語](README.md)

This toolkit compares "voices" (consultation records, posts about everyday troubles) with policy documents (programs, strategies, guides to help lines) to find where they do not meet. An AI coding agent (Claude Code, Codex, OpenCode, ...) does the work by following the playbook in `agent/`; the numbers come from fixed, reproducible tools.

It separates two kinds of gaps:

- **Linguistic gap**: the document that answers a voice exists, but the voice's own words do not reach it by search. Rewriting (HyDE / reverse HyDE) can bridge it.
- **Content gap**: even after rewriting and reading the documents in full, nothing answers the voice. These are candidates for new or extended policy.

> Status: prototype (v0.2). Judgments are made by LLMs; have people in the field spot-check them before using the results in a report.

**Note:** the playbook, prompts and tool messages are written in Japanese, and the example policy wiki covers Japanese national programs. The method itself is language-independent.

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

## Getting started

1. Install Node.js 22+, then run `npm ci` in this folder (on Windows PowerShell, use `npm.cmd`). If you are not sure how to install it, do step 3 first: the agent checks whether Node.js is present and, if not, walks you through installing it, asking before each step.
2. Run `npm run env-check` to collect hints about your LLM environment.
3. Open **this folder (the top folder, where `README.md` is)** with your coding agent and ask it to run the first-time environment check. The entry file `AGENTS.md` sends the agent to the playbook `agent/AGENTS.md`, which runs the check (`agent/guide/setup.md`) and fills in the site settings in `agent/SITE.md` with you.
4. Put what to compare against and the voices in place for your use case (table below), then ask the agent to analyze the voices.

| | Match against a policy wiki | Match many voices against a few documents |
|---|---|---|
| Policy side | Put source documents in `agent/policy_unprocessed/` and ingest them (this builds `agent/policy_wiki/`), or start from the example in `examples/` (`agent/guide/procedures.md` 4.0) | Put the document files under `data/local/` |
| Voices | Put them in `agent/voice_unprocessed/` | Put them under `data/local/` (they are not picked up automatically; give their path in the settings) |
| Settings | None needed (measurement settings: `vpg.candidate.config.json` at the top) | Copy `agent/bulk.config.example.json` to `agent/bulk.config.json` and give the paths of the documents and voices, and a description of where the voices come from (`agent/guide/bulk.md` 4.6.1) |
| Results | Numbers in `data/local/runs/`. Put only checked, final reports in `agent/voice_result/` | Intermediate results and report drafts in the settings' `run` folder (the tools stop unless it is under `data/local/`). Put the checked final report in `agent/voice_result/` |

- Embeddings are computed locally (bge-m3; about 560 MB is downloaded from Hugging Face on first use). Voices are never sent to an embedding service.
- Matching against a policy wiki needs no API key: the agent you opened answers the requests the tools write out. Large volumes of voices run through an LLM API: Anthropic (default, Message Batches), OpenAI (Batch API), OpenRouter, a local LLM, or another OpenAI-compatible endpoint (Azure OpenAI, Google Gemini, ...). In the first session the agent checks with you which API keys you have and which provider to use (keys go in `.env`, never into the chat). Estimate the cost from a small trial before running everything.

## Layout

| Path | Contents |
|---|---|
| `AGENTS.md`, `CLAUDE.md` | Entry points for coding agents; they point to the playbook `agent/AGENTS.md` |
| `.agents/skills/`, `.claude/skills/` | Skill for writing reports for government (`vpg-report`). Same content; each agent looks in a different place |
| `agent/` | The playbook (`AGENTS.md` is read every time; `guide/` has task-specific procedures), site settings (`SITE.md`), tools (`tools/`), and folders for the wiki and voices |
| `data/local/` | Voices and anything derived from them (intermediate results, measurements, discovery results). Never committed. Inside the repository, the tools write voice-derived output only here |
| `data/work/` | Search indexes and caches built from policy documents (no voices; rebuildable, so not committed) |
| `data/external/` | External data with terms of use (e.g. public consultation datasets), used locally only |
| `MANIFEST.json` | List of distributed files with hashes (to check that a copy is complete) |
| `vpg.candidate.config.json` | Measurement settings (default; the agent you opened answers the LLM requests) |
| `vpg.candidate-api.config.json` | Measurement settings for running the LLM steps through an API |
| `vpg.config.json` | The prototype's first settings (only for tests and comparisons) |
| `config/` | Parts read by the measurement settings (e.g. the list of people imagined for reverse HyDE) |
| `src/`, `scripts/` | Measurement tools (search, HyDE / reverse HyDE, judging, aggregation, agreement) |
| `prompts/` | Prompts for the measurement layer (`fit_criteria.md` is shared verbatim by the judge and the gold-labeling brief) |
| `docs/` | Design (`design.md`, `wiki-design.md`), research design (`research-design.md`), notes on making the AI accountable to one site (`kami.md`) |
| `examples/` | Example: the policy wiki built during the prototype (73 Japanese national programs in welfare, labor, health, child care, education and law) |
| `test/` | Tests (`npm test`) |

Names inside `agent/`: `policy_processed/` holds ingested source documents (what wiki quotes are checked against), `voice_processed/` holds voice files that have been matched, `history/journal/` is the work log for people, `history/versions/` is the file history for restoring, and `policy_wiki_snapshots/` holds the wiki versions used in measurements.

## Handling voices

- Voices and anything derived from them (summaries, embeddings, judgments) are never committed (see `.gitignore`).
- Source documents (`agent/policy_unprocessed/`, `agent/policy_processed/`), the file history (`agent/history/versions/`) and site settings (`agent/bulk.config.json`) are also left out of Git by default. Check each source's terms of use and track only those you may publish.
- The work log (`agent/history/journal/`) and site settings (`agent/SITE.md`) are tracked so the next person can pick up the work. They describe the site, so leave them out of any public repository (`.gitignore` has commented-out lines for this).
- Voices may only pass through LLM environments the site has approved: enterprise contracts that do not train on inputs, or local models (`agent/AGENTS.md` rule 9, `docs/research-design.md` chapter 8).
- Reports carry only topic summaries drawn from several voices, with counts. Neither verbatim voices nor one-by-one paraphrases appear in them.
- `.gitignore` does not apply when you zip the whole folder. To pass the toolkit on to another site, hand over the original distribution (the ZIP or the release in the repository), not the folder you work in.

## Acknowledgements

- HyDE (Gao et al., 2022) and reverse HyDE (generating likely questions from documents)
- Topic discovery and summarization draw on TopicGPT, LLooM, GoalEx, TnT-LLM, Google Jigsaw's Sensemaker, and divcon (`agent/guide/bulk.md` 4.7.1)
- The policy wiki follows the idea of an LLM-maintained wiki (`docs/wiki-design.md`)

## License

[MIT](LICENSE) for the code and the playbook. The source documents under `examples/*/policy_processed/` are copies of documents published by their issuers and are not covered by the MIT License; each file states its source and terms of use at the top.
