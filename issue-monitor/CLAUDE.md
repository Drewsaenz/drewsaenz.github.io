# issue-monitor — CLAUDE.md

## Purpose

A race and issue monitor for public-affairs work. It collects public news (RSS), video transcripts
(YouTube, via TranscriptGPT) and posts (X API), pulls out attributed facts for each watchlist, and
writes a digest of what changed. It is the news layer of `cfb-forecast-log` (`src/news.ts` there)
with football availability swapped for watchlists. There are no forecasts, markets or models here.

## Stack

Node 20+, TypeScript run with `tsx`, SQLite via `better-sqlite3` (`data/monitor.db`), `cheerio`,
`zod`, `@anthropic-ai/sdk`. No framework. `npm test` (node:test), `npm run typecheck`.

## Hard rules

1. **Public sources only.** Nothing learned from client work, private channels or paid research goes
   into the inbox, a watchlist `context`, or a fact. This log may be shared; treat it that way.
2. **Watchlists stay out of git.** This repository is public. `config/monitor.json`, `data/` and
   `reports/` are gitignored. Never commit a real watchlist, and never put a client or a tracked
   person's name in code, tests, fixtures, commit messages or this file.
3. **Append-only log.** `facts` and `fact_voids` refuse UPDATE and DELETE (triggers). A wrong fact is
   voided with a reason (`npm run facts:void`), never edited. Voiding cannot be undone.
4. **Facts, not opinions.** The extractor drops predictions and a writer's or host's analysis. A named
   person's public statement is a fact attributed to that person. Do not add sentiment scores,
   rankings or forecasts without asking Drew.
5. **Quotes are verified.** A quote is stored only when the source text contains it
   (`verifiedQuote`). Do not loosen that check.
6. **GET only, and polite.** One request per feed per run, one page fetch per short item, 2s apart,
   a real User-Agent. No scraping of x.com or of sites behind a login or paywall.
7. **Never read or print `.env`.**

## Layout

- `config/monitor.example.json` — the config shape: `watchlists`, `feeds`, `x.queries`. Copy to
  `config/monitor.json`. Validated by `src/config.ts`.
- `data/inbox/<collection>/*.md` — collected documents. Front matter (title, channel, url, published,
  saved, source, video_id) then text; transcripts have `[m:ss]` lines. Same format TranscriptGPT writes.
- `src/watchlists.ts` — a watchlist's entity names, aliases and terms become one whole-word regex.
  That regex decides which feed items are saved and which passages are sent for extraction.
- `src/sources/rss.ts` — RSS and Atom. `src/sources/x.ts` — X API v2 recent search.
- `src/extract.ts` — passages -> batches (several documents per call) -> Claude with a zod schema ->
  `facts`. `fact_runs` records each (watchlist, document) so re-runs cost nothing.
- `src/digest.ts` — facts for a period, grouped by subject, speculation (confidence < 0.5) split out.
  "N outlets" = distinct channels with the same subject and kind in the period. It is a rough signal.

## Jobs

- `npm run collect:rss -- [--dry] [--all]`
- `npm run collect:x -- [--dry]` (needs `X_BEARER_TOKEN`)
- `npm run facts:extract -- [--watchlist id] [--dry-run] [--limit N] [--force]` (needs API credentials;
  `--dry-run` prints the token estimate and calls nothing)
- No-API path: `npm run facts:windows`, then a Claude Code session writes `<name>.facts.json` next to
  each `data/work/<name>.windows.json` (`{ "facts": [...] }`, the `FactSchema` shape), then
  `npm run facts:import`. Same storage path, `model = 'manual'`.
- `npm run digest -- [--watchlist id] [--since 24h] [--stdout]` -> `reports/<watchlist>/<date>.md`

## Status (2026-12-06)

- Built and tested offline: 17 tests, plus one end-to-end run (collect from a local sample feed ->
  windows -> hand-written facts -> import -> void -> digest).
- **Not yet run:** `facts:extract` against the API (no key where this was written); `collect:x`
  against the live X API; any real feed URL (news hosts were blocked there). First real run of each
  should be `--dry` / `--dry-run`.
- **YouTube is not wired yet.** TranscriptGPT's `watch.js` writes every collection to every target in
  its `targets.json`. Adding this inbox as a target works for this project (set `collections` on each
  watchlist), but political transcripts would then also land in `cfb-forecast-log/data/transcripts`,
  where `news:extract` would pay to read them. TranscriptGPT needs per-channel targets first. Ask Drew
  before changing either project.
- Extraction does not use the API's refusal-fallback option: a declined batch is logged and its
  documents stay unprocessed for the next run.
