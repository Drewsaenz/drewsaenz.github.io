# issue-monitor

Watches public news, video transcripts and posts for the races and issues you list, and writes a
digest of attributed facts: who said, filed, endorsed, spent or voted what, with a link to the source.

## Setup

```sh
npm install
cp config/monitor.example.json config/monitor.json   # then edit; it is gitignored
cp .env.example .env                                  # keys are optional, see below
```

A watchlist is a race, issue or organization: the names to track (with the other ways each is
written), topic phrases, and a sentence on what matters. Only text that mentions one of those names
or phrases is saved and read.

## Daily run

```sh
npm run collect:rss                 # save matching articles to data/inbox/
npm run facts:extract               # read new documents, store facts (Claude API)
npm run digest -- --since 24h       # write reports/<watchlist>/<date>.md
```

Preview first with `npm run collect:rss -- --dry` and `npm run facts:extract -- --dry-run`.
`cron.example` has a schedule.

## Sources

| Source | How | Needs |
|---|---|---|
| News | RSS or Atom feeds in the config, including Google News search feeds | nothing |
| YouTube | TranscriptGPT's channel watcher writing into `data/inbox/` | see CLAUDE.md, not wired yet |
| X | Official API v2 recent search (`npm run collect:x`) | `X_BEARER_TOKEN`, a paid X API plan |

## Without an API key

`npm run facts:windows` writes the passages to `data/work/`. A Claude Code session writes the facts
files next to them, and `npm run facts:import` stores them.

## Fixing a wrong fact

`npm run facts:void -- --id N --reason "why"`. The fact stays in the log and leaves the digest.
