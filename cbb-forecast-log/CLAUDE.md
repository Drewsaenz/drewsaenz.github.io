# cbb-forecast-log — CLAUDE.md

College basketball sibling of `../cfb-forecast-log`. Same goal, same rules: log Drew's own win probabilities next to
Kalshi and the Vegas line at fixed times, score them after the games, and find out cheaply whether a model beats the
market before any money is at risk. **This is NOT a trading bot.** No orders, no Kalshi auth, no API keys with trading
permission, not even behind a flag.

**Phase 1 (built 2026-12-12): the data.** Everything CollegeBasketballData.com (CBBD) offers that a game model can use,
in `data/cbb.db`, seasons 2021-2027. **Phase 2 (built 2026-12-12, Drew: "use all this data for my projections"):
forecasts** (below) and a news pipeline (below). First rows: the 2026-12-12 morning snapshot, 91 games.

## Hard rules (carried over)

1. Append-only forecast log once phase 2 exists; fixed snapshot times; manual rows never scored.
2. Model versions immutable: a change is a new `model_version`.
3. Fail loud, write nothing partial: every response is validated before it is stored, each window or season block is
   one transaction.
4. GET only. Kalshi read-only and unauthenticated.
5. Never print or read `.env`. Keys never go in chat or in the repo.
6. **Shared allowance.** CBB and CFB draw on one monthly CBBD/CFBD call pool (`/info` says `sharedPool`). The football
   jobs come first: every run has a hard cap (`CBBD_MAX_CALLS`, default 400), and big backfills are run by hand, one
   season at a time, after `npm run info`.

## Source: CollegeBasketballData (api.collegebasketballdata.com)

- Auth `Authorization: Bearer $CBBD_API_KEY`, else `CFBD_API_KEY`: the same key works for both sites (one Patreon
  membership, one key, one allowance; CBBD's email of 2026-12-11). Tier 3 adds daily ratings history for 2014-2026. Endpoint list and response shapes come
  from the official client (`npm view cbbd`, 1.32.1); `src/cbbd.ts` validates the fields we break out and keeps each
  whole row as `raw` JSON, so nothing the API returns is lost.
- Seasons are numbered by the year they end (2025-26 = 2026; the season under way in Dec 2026 is **2027**). `checkSeason` fails loud if the feed disagrees.
- Date-range endpoints (`/games`, `/games/teams`, `/games/players`, `/lines`) are pulled in 3-day windows (players: 1 day).
  The API's row cap is undocumented: a response of `SPLIT_AT` (1000) rows or more is split in half and refetched.
  Both ends of the date filter are inclusive, so a window runs 00:00:00 to 23:59:59 UTC of its last day (the first
  version ended at the next midnight, a 7 pm ET tip, and got those games twice; upserts kept the tables right).
- First real run (2026-12-12, season 2027): 146 calls for backfill + ratings history + one `daily`. Every response passed
  validation unchanged. 2,156 games (D1 plus non-D1 opponents; 1,722 final D1 vs D1), pre-game Elo on every one, a box
  score for every final game, lines from Draft Kings and Bovada on 1,716 games (posted on game day: future dates have
  none), 365 D1 teams. `/ratings/history` labels Nov 2-18 `replay` (rebuilt later) and Nov 19 on `published`.
- Windows that ended 3+ days ago are final: cached in `data/cache/cbbd/` and recorded in `sync_done`, never fetched again.
- `/ratings/history`: daily point-in-time adjusted efficiency + SRS (`ratings_daily`). Tier 2 has the current season
  only; earlier seasons need Tier 3. This is the leak-free rating input for the current season.
- Past seasons: every game row carries both teams' **pre-game Elo** (`home_elo_start`, `away_elo_start`), leak-free.
  `ratings_snapshots` for a finished season are end-of-season values (as_of = Apr 30) and leak into any fit on it.
- `ratings_snapshots` also keeps our own daily copy of `/ratings/adjusted`, `/ratings/srs`, `/ratings/elo` (as_of = UTC date).
- Not pulled (heavy, no model use yet): play-by-play, lineups, substitutions, shooting splits, recruiting, portal, draft.

## Commands

| Command | Calls | Does |
|---|---|---|
| `npm run info` | 1 | Key check: tier, products, calls used/left this month, reset date |
| `npm run backfill -- --season 2027 [--players]` | ~180 (+~165 with players) | One season: teams, games, team box scores, lines, season stats, rankings, end-of-season ratings. Resumable |
| `npm run backfill -- --from 2021 --to 2025` | ~900 | Several seasons |
| `npm run ratings:history [-- --season 2027]` | 1/day of season | Daily point-in-time ratings since Nov 1 |
| `npm run daily [-- --players]` | ~16 (+2) | Cron: games -3..+7 days, box scores, lines, today's ratings; player season stats Mondays |
| `npm run status` | 0 | What is stored, by season |

A run that hits its call cap stops with exit code 3 and a warning; everything fetched is saved; rerun to continue.

## Tables (`db/schema.sql`)

`conferences`, `teams`, `games` (scores, status, seeds, pre/post Elo), `game_team_stats` (pace, possessions, rating,
four factors), `game_player_stats`, `lines` (per provider: spread, total, moneylines, opening numbers),
`ratings_daily`, `ratings_snapshots`, `team_season_stats`, `player_season_stats`, `rankings`, `sync_done`.
All have `raw` JSON except the narrow ones. Home perspective throughout (negative spread = home favored).

## Forecasts (phase 2)

- **Kalshi**: series `KXNCAAMBGAME` (confirmed 2026-12-12; `KXNCAABGAME` has no markets). Two mirror markets per game,
  `yes_sub_title` = team, prices as dollar strings, markets open about 3 days ahead. `src/kalshi.ts` maps each market
  to a stored CBBD game (team names via `config/team-aliases.json` `kalshi`, St. = State, kickoff date within a day).
  Non-D1 opponents are skipped with a warning; any other unmapped market fails the snapshot.
- **v1-blend** (`src/model/v1.ts`, `config/model-v1.json`): mean of two no-intercept logistic sources (no intercept, so
  a game's two markets sum to 1), clamped to [0.02, 0.98]. Elo: pre-game Elo diff + home (h = +1/-1/0 neutral), fit on
  2021-2026 (32,384 games). Net: point-in-time net rating diff (`ratings_daily`, a rating dated D covers tips before
  10:00 UTC on D) + home, fit on this season's games so far (1,516).
- **v2-anchor**: `sigmoid(a*logit(vegas) + b*logit(v1))`, fit leave-one-season-out with out-of-fold Elo standing in for
  v1. Vegas = normal on the spread, sd fit on 2021-2026 (10.95). Lines: Draft Kings, then Bovada, ESPN BET, consensus.
- First fit (2026-12-12): a 0.871, b 0.182. Past seasons, leave-one-season-out Brier: line 0.1785, Elo 0.1927, anchor
  0.1783. This season's last third (506 games): line 0.1631, v2 0.1645, v1 0.1860. Same story as football: the line is
  hard to beat with ratings alone.
- `npm run fit` (no API calls) refuses once v1/v2 rows exist (`-- --dry-run` still prints the fit). A refit is a new version.
- **Snapshots** (`src/forecast.ts`): `morning` (10:00-14:00 CT window; today's games by Central date; outside the window
  `-- --force` logs manual rows), `pregame` (every 30 min, games tipping within 90 min), `manual` (every open market,
  never scored). One snapshot per game and kind. A morning snapshot fails if today's ratings are not stored. At least
  half the rows must have a Kalshi quote. ~2 CBBD calls per snapshot.
- **resolve** grades from stored games (run after `daily`); voids: a pregame row whose tip moved 3+ h, a morning row
  whose tip moved 24+ h, cancelled games, games unplayed 4+ days after their date (`forecast_voids`).
- **report**: Brier and log loss per kind and model vs Kalshi and Vegas, one market per game, `reports/cbb-YYYY-MM-DD.md`.
- Schedule: `cron.example` (append after the cfb block; uses its own `CBB` variable).

## News (phase 2)

- TranscriptGPT (`~/Desktop/Home/TranscriptGPT`) saves collections `cbb shows` (YouTube) and `cbb rss news` (articles)
  into `data/transcripts/`. `targets.json` routes them here only (`only` / `exclude` per target, `targets.js`), so
  cfb-forecast-log's hourly extraction never reads basketball.
- Feeds (rss.json, per-feed `include`/`exclude`/`minChars`): Yahoo CBB, NBC Sports CBB, RotoWire CBB (newest 5 items
  only, polled every 15 min via `node rss.js --only rotowire`). Channels (channels.json): The Field Of 68, CBS Sports
  College Basketball, Locked On College Basketball, Hoops HQ Sports, EvanMiya. Rejected in research: ESPN (WAF), CBS
  RSS, Action Network, On3, SI and Fox feeds. Official reports: see "Official availability reports" below.
- `npm run news:extract` (Haiku, `NEWS_MODEL`; `-- --dry-run` sizes it with no calls) -> `news_facts`: team and player
  resolved to CBBD (player via this season's `player_season_stats`; a fact with no team takes the team of the one
  D-I player with that name). Positions G/F/C/coach. `npm run news:facts [-- --team X]` lists them.
- First run (2026-12-12): 17 articles, 33 facts, 47k in / 10k out tokens (about $0.10).
- `npm run news:grade` checks every upcoming-game fact against the team's next box score (did he play?), by outlet.
  The weekly report carries the same table ("News check").

## Availability models (approved by Drew 2026-12-12, design and fit in `DESIGN-avail.md`)

Logged on every snapshot next to v1/v2 (`src/model/avail.ts`, `config/model-avail.json`). First rows of a kind come at
the next snapshot of that kind (one snapshot per game and kind).

- **v3-avail**: `logit(v1) + k * (lost(opp) - lost(yes))`, k = 4*phi(0)/vegas_sd per point, lost = 1.1 points x
  minutes share x status weight per missing regular, capped at 6 per team.
- **v4-anchor-avail**: v2-anchor + `k * 0.74 * fade * (fresh(opp) - fresh(yes))`, fresh = only players who played the
  team's last game (news the line may not have priced), fade 1 morning / 0.5 pregame. No line: v3.
- 1.1 and 0.74 are fit on 2021-2027 player box scores (29,307 games, `scripts/absence-check.py`); status weights (out 1,
  doubtful .75, questionable .4, limited .25, probable .1), the cap and the fade are priors. Changing any of them after
  rows exist is a new model_version.
- Regular: 3+ of the team's last 5 box scores at 15+ mpg (prior games only, 4+ box scores needed). A player out for 3 of
  the last 5 is not a regular, so long absences cost nothing (football's double count).
- News layering: official report since the previous game first (facts with model `availability-report`); otherwise each outlet's latest word, 2 outlets or RotoWire alone, most
  severe status with more than half the votes; recaps, confidence under 0.5, news older than 8 days or before the
  previous tip (+3 h) are dropped, season-long statuses kept until the player plays a game after them.
- First day (2026-12-12): no game moved. The facts on hand were long absences (no longer regulars) or single outlets.
- Player box scores: `daily --players` pulls the last 2 days (2 calls); 2021-2027 are stored.
- `npm run avail:check [-- --date YYYY-MM-DD] [--all]` previews a day: players, statuses, outlets, points.

- Since 2026-12-16 only facts already stored at the snapshot time count (`extracted_at`), so a replay sees what the
  snapshot could have seen.

## Points model and research records (kept by Drew 2026-12-16)

Shared with football: `../cfb-forecast-log/src/model/points.ts` (`cbb-points-v1`) and `../cfb-forecast-log/src/research.ts`.
Full description in that project's CLAUDE.md ("Points model", "Research records"). An edit there changes both sports.

- `cbb-points-v1`: projected score from this season's finals with box scores. Points per possession (attack, allowance) times
  projected pace, prior 5 games, home 3 points, margin sd 10.95, total sd 15; needs 3 games per team. No market input.
  Not a `forecasts` row and not shown on the board. Backtest (2026-12-16, 29,641 games, run from the football project): worse
  than the closing line in every season (margin MAE 9.25 vs 8.83, total 13.41 vs 12.94); its cover and over chances are noise.
- `forecast_research` (one row per game and snapshot kind, tied to v2-anchor) and `price_checks` (pregame Kalshi quotes) live in
  `data/cbb.db`, append-only. The pick rules and fee come from the football `config/scoring.json`. Nothing displays them yet.
- `resolve` also voids a row whose snapshot is at or after the revised tip.
- The basketball board reads each game's newest scheduled snapshot that is not voided, and every model from that same snapshot.

## Basketball screen in Forecast Desk (2026-12-12, for sharing with Nick)

Forecast Desk (`../cfb-forecast-log`, `npm run app`, port 3300) has a Football / Basketball switch. Basketball is `/cbb`:
`src/app/page.html` (the page) and `src/app/view.ts` (read-only queries: board, game, teams, team, news, results, health,
served as `/cbb/api/<name>`). view.ts imports only node built-ins: the cfb server opens `data/cbb.db` read-only with its own
driver and passes the handle in. No actions, no writes, so every viewer (Tailscale share included) sees all of it.
Board = each day's games, home team's chance: v2-anchor ("Model"), v1-blend ("Ratings"), Kalshi, Vegas, edge, injury flags
from `news_facts`; a row opens every snapshot, the lines, both teams' ratings, rotation and news. Scores and ratings move
once a day (the 05:43 `daily`). Private only: it shows CBBD ratings and player stats, which are not published anywhere.

## Polymarket (2026-12-12, Drew: "Yes, add it")

A second market price on every forecast row, next to Kalshi. `src/polymarket.ts`: public Gamma API
(`gamma-api.polymarket.com/events?series_id=`, cbb 10470, cfb 12756), GET only, no key, no order or sign-in code; the
trading code in `~/Projects/kalshi` is not used. The file imports nothing, and cfb-forecast-log's snapshot reads it too.

- One moneyline market per game. Names carry mascots ("North Carolina Tar Heels"): `polyTeam` tries the name, then drops up
  to 3 trailing words, through the Kalshi aliases. An event is used only when both teams are the two teams of one stored
  game within 36 hours; anything else is counted as not matched, never guessed.
- Columns on `forecasts`: `poly_bid`, `poly_ask` (cents, yes_team's side), `poly_mid` (only when both sides are quoted
  within 10 cents: `MAX_SPREAD`), `poly_slug`. Added by `openDb` on existing databases; the append-only trigger
  (`trg_forecasts_resolve_only2`) covers them. Rows logged before 2026-12-12 have NULL.
- **Not a reason to lose a snapshot**: a failed fetch or unmatched event is a warning and the columns stay NULL. This is
  the one source that does not fail loud, on purpose (a pregame row cannot be retaken).
- Scored as a third market: `report` has a Polymarket Brier column (games with a `poly_mid`); the Basketball screen shows
  it on the Board, in each game's snapshots and in Results.
- First check (2026-12-12, on a copy): 199 events, 147 matched; of 318 markets 271 had a Polymarket quote and 196 a tight
  mid, on average 0.4 points from Kalshi (largest gap 2.5).

## Official availability reports (2026-12-12, Drew: "add the NCAA and SEC availability report fetchers")

- Fetch: TranscriptGPT's `availability.js --only SEC-MBB,NCAA-MBB,B12-MBB,A10-MBB,ACC-MBB,BE-MBB,B10-MBB,MVC-MBB` (sources in its `availability.json`, `default: false` so
  the football cron's plain run is unchanged). Both come from the vendor HD Intelligence, public and without login:
  - SEC-MBB: `POST app.hdintelligence.com/api/get-publish-public` with sport "Men's Basketball" (football's request with
    another sport). SEC conference games, so expect reports from early January.
  - B12-MBB and A10-MBB (added 2026-12-12, Drew: "add the Big 12 and A-10 report fetchers too"): the same request with
    organization `B12` / `A10`. The vendor answers "Invalid parameters" for names it does not know, so these are valid.
    Conference games; the A-10 posts about 2h45m before tip. Long school names the reports may use (Brigham Young,
    Central Florida, Virginia Commonwealth, St. Joseph's) are aliased in `config/team-aliases.json` `kalshi`.
  - ACC-MBB, BE-MBB, B10-MBB (added 2026-12-12, Drew: "add the ACC, Big East and Big Ten fetchers too"): organization
    `ACC` / `BE` / `B10`. Big East and Big Ten had live "Game Day" reports that day (morning of the game, about 3 hours
    before tip), stored: 10 facts. Basketball rows carry no position ("#1 Jay Rodgers"); the fetcher's `splitName` and
    `cleanName` here both drop the jersey. A "Report Pending" game has no rows and stores nothing.
  - MVC-MBB (Missouri Valley, added 2026-12-12, Drew: "sure"): organization `MVC`; first report expected Dec 14.
  - Every school name in the vendor widget's conference lists (104) resolves to CBBD; Southern California, Southern Ill.,
    St. John's (NY) and UNI are aliased. Players who have not played this season get no athlete id (cannot be regulars).
  - NCAA-MBB: `GET par.hdintelligence-app.com/api/ncaa-publish-mbb`, the feed behind ncaa.com's D-I men's page. Games carry
    a `Region`, so it looks built for the NCAA tournament; expect `{}` until March.
  - Both returned `{}` (nothing posted) on 2026-12-12. A file is written to `data/availability/<source>/` only when the
    reports change. The fetcher is a POST, so it stays in TranscriptGPT (this project is GET-only).
- Store: `npm run news:availability` (`src/availability.ts`, ported from football): one team per report becomes facts at
  confidence 1, `model = 'availability-report'`, as_of = posting time, long-term Out (`exempt`) is season scope. An
  "Available" row is stored only when it clears a non-available fact for that player from the last 21 days. A report
  team that does not resolve to a CBBD school fails the job (add it to `config/team-aliases.json` `kalshi`).
- Cron: fetch at :20/:50 and store at :25/:55, 08:00-23:59 daily (`cron.example`), ahead of the :35/:05 pregame snapshot.
- Known gap (as in football): a report that lists nobody for a team stores no facts, so it does not clear that team's
  news the way a listed report does.
- Checked 2026-12-12 on a copy of the database with a made-up SEC report: Oklahoma's Xzayvier Brown (0.81 share) Out moved
  v3 0.89 points; v4 stayed 0 because he had missed the previous game too (already priced); the rerun stored nothing.

Board restyle (2026-12-12, `src/app/page.html`): each game is two lines (visitor, then home, with scores), a win-chance line for the home team (model dot, Kalshi bar, Vegas diamond, the model-Kalshi gap shaded), filter chips with counts (all, still to play, 5+ points apart, injury news), the home line under Vegas, and the two ratings-only models behind "Show the ratings-only models". Team conferences on the Teams tab come from this season's games (`CONF` in `src/app/view.ts`): CBBD's /teams list is years out of date for schools that moved.

Game page restyle and live status (2026-12-12, `src/app/page.html`): a game opens with a scoreboard header, "How it moved" is one row per look with every model beside the prices (plus a line chart once there are two scored looks), and each team card leads with rating tiles. `gstate` reads game state by the clock as well as the feed: statuses and scores only refresh when `snapshot:pregame` runs (:05 and :35), so a scheduled game past its tip time shows as live, and as "Score soon" after 3.5 hours.

News tab restyle (2026-12-12): each team lists one entry per player, his latest report with the earlier ones behind "N earlier reports", worst status first; the team line counts players out or doubtful, questionable and back; chips filter by those groups. The helpers (`nplayers`, `nplayer`, `nchips`) are the same text in the football page (`src/app/page.ts`) and the basketball page (`src/app/page.html`): change both.
Teams tab restyle (2026-12-12, `src/app/page.html`): the list has a conference picker, a net-rating bar per team and national offense and defense ranks (worked out in the page from the full list); a team page opens with Record, Net rating, Offense and Defense tiles, a net-rating line for the season (`trendChart`), W/L marks on the schedule with the next game highlighted (each row opens that game), and news as one entry per player (`nplayers`). No query changed.
Results tab restyle (2026-12-13, `src/app/page.html`): a Morning / Before tip-off switch drives the tiles (model, Kalshi, Polymarket, Vegas Brier, each with its gap to the model) and a dot plot of every forecaster on a zoomed Brier scale (`dotPlot`, best first; a market priced on fewer games says how many); calibration is a chart against the diagonal (`calChart`) above its table; By day adds "Model ahead by"; the full model-by-look table sits behind a disclosure. No query changed. The football results view (tracker, `src/results.ts`) already had charts and was left alone.
