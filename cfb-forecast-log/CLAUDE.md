# cfb-forecast-log — CLAUDE.md

## Purpose

A small, boring worker that logs my own win-probability forecasts for college
football games next to the Kalshi market price and the Vegas closing line, then
scores them after games resolve. The point is to find out, cheaply, whether my
model beats the market after fees **before** any money is at risk.

This is NOT a trading bot. v1 places no orders and holds no API keys with
trading permission. Do not add order placement, even behind a flag.

## Stack

- Node 20+, TypeScript, run with `tsx`
- SQLite via `better-sqlite3` (single file: `data/forecasts.db`)
- `node-cron` for scheduling, or plain shell cron calling `npm run <job>`
- `zod` for validating API responses before they touch the DB
- No framework, no ORM, no web UI in v1. Reports are printed as tables to stdout
  and written to `reports/YYYY-WW.md`.

## Hard rules

1. **Append-only log.** Rows in `forecasts` are never updated or deleted except
   to fill `outcome` and `resolved_at` once a game is final. Never backfill a
   prediction for a snapshot time that has already passed.
2. **Fixed snapshot times.** Forecasts are recorded only at the scheduled
   snapshot times (see Jobs). An ad-hoc run writes a row with
   `snapshot_kind = 'manual'` and manual rows are excluded from scoring.
   The snapshot job enforces this: see "Snapshot guards" under Jobs.
3. **Model versions are immutable.** Changing weights, inputs, or the fit =
   new `model_version` string. Old rows keep their version.
4. **Be polite to sources.** FEI is scraped at most once per day, cached to
   `data/cache/fei-YYYY-MM-DD.html`, with a real User-Agent and a 2s delay
   between requests. Never redistribute FEI numbers; they stay local.
5. **Fail loud, write nothing.** If any source fails validation, the job exits
   non-zero and writes no partial rows for that snapshot.

## Data sources

### CollegeFootballData (CFBD)
- Base: `https://api.collegefootballdata.com`
- Auth: `Authorization: Bearer $CFBD_API_KEY` (tier-2 key, 30k calls/mo —
  budget ~200 calls/week, cache aggressively)
- Endpoints used:
  - `GET /games?year=&week=&seasonType=regular` → schedule, final scores
  - `GET /lines?year=&week=` → spreads/totals by book; take consensus or
    the book with the latest `updated` timestamp
  - `GET /ratings/sp?year=` → SP+ overall rating per team
  - `GET /ratings/elo?year=&week=` → Elo per team
  - `GET /ratings/fpi?year=` → FPI (optional third rating)

### FEI (bcftoys.com)
- Weekly team ratings table. Scrape with `cheerio`.
- Respect `robots.txt` and site terms; one fetch per day max.
- Store: `team, week, fei, ofei, dfei, fetched_at`.
- Team names differ from CFBD. Maintain `config/team-aliases.json` and fail
  the job if any FEI team cannot be mapped.

### Kalshi (public market data, read-only)
- Base: `https://api.elections.kalshi.com/trade-api/v2`
- Public GET endpoints need no auth. Do not add auth headers in v1.
- Discover the NCAAF game-winner series via `GET /series` or
  `GET /markets?series_ticker=...` (expected `KXNCAAFGAME` — verify on first
  run and store the confirmed value in `config/kalshi.json`).
- Per market, store `yes_bid, yes_ask, volume, open_interest` from
  `GET /markets/{ticker}` (and `GET /markets/{ticker}/orderbook` if depth is
  needed later).
- Map each market to a CFBD `game_id` using team names + kickoff date. Fail
  the job on unmapped markets rather than guessing.

### Polymarket (public market data, read-only; added 2026-12-12, Drew)
- A second market price on every forecast row: `poly_bid`, `poly_ask` (cents), `poly_mid` (only when the two sides are
  within 10 cents), `poly_slug`. Reader and matching rules live in `../cbb-forecast-log/src/polymarket.ts` (public Gamma
  API, GET only, no key; see that project's CLAUDE.md). No order or sign-in code, and the trading code in
  `~/Projects/kalshi` is not used.
- A failed fetch or an unmatched event is a warning and the columns stay NULL: Polymarket never fails a snapshot.
- The report's Brier table has a Polymarket column, the feed's `forecasts.json` carries the three price columns and
  `results.json` a `polymarket` Brier, and the Games tab shows a Polymarket column once a game has one.
- First check (2026-12-12, on a copy): 24 open events, all 24 matched; 40 of 82 markets had a tight quote, on average
  0.5 points from Kalshi. Backup before the column change: `data/forecasts.backup-2026-12-12.db`.

## Schema (`db/schema.sql`)

```sql
CREATE TABLE games (
  game_id        INTEGER PRIMARY KEY,   -- CFBD id
  season         INTEGER NOT NULL,
  week           INTEGER NOT NULL,
  kickoff_utc    TEXT NOT NULL,
  home_team      TEXT NOT NULL,
  away_team      TEXT NOT NULL,
  neutral_site   INTEGER NOT NULL DEFAULT 0,
  home_points    INTEGER,
  away_points    INTEGER,
  completed      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE ratings (
  season   INTEGER NOT NULL,
  week     INTEGER NOT NULL,          -- week the rating was published for
  source   TEXT NOT NULL,             -- 'sp', 'elo', 'fpi', 'fei'
  team     TEXT NOT NULL,             -- CFBD canonical name
  rating   REAL NOT NULL,
  extra    TEXT,                      -- JSON for sub-components (ofei/dfei)
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (season, week, source, team)
);

CREATE TABLE markets (
  ticker      TEXT PRIMARY KEY,
  game_id     INTEGER NOT NULL REFERENCES games(game_id),
  yes_team    TEXT NOT NULL,          -- team that pays $1 on YES
  close_utc   TEXT
);

CREATE TABLE forecasts (
  id              INTEGER PRIMARY KEY,
  game_id         INTEGER NOT NULL REFERENCES games(game_id),
  ticker          TEXT REFERENCES markets(ticker),
  snapshot_kind   TEXT NOT NULL,      -- 'tuesday' | 'pregame' | 'manual'
  snapshot_utc    TEXT NOT NULL,
  model_version   TEXT NOT NULL,
  my_prob         REAL NOT NULL,      -- P(yes_team wins)
  yes_bid         INTEGER,            -- cents
  yes_ask         INTEGER,            -- cents
  market_mid      REAL,               -- (bid+ask)/200
  vegas_spread    REAL,               -- home-perspective closing spread
  vegas_prob      REAL,               -- spread → P(yes_team wins)
  outcome         INTEGER,            -- 1 yes_team won, 0 lost, NULL pending
  resolved_at     TEXT
);

CREATE INDEX idx_forecasts_game ON forecasts(game_id, snapshot_kind);
```

## Model v1 (`src/model/v1.ts`, `model_version = 'v1-blend'`)

Keep it dumb on purpose. This is the baseline everything later must beat.

1. For each rating source, compute `diff = rating(yes_team) - rating(opponent)`,
   plus a home-field term (`+2.5` points-equivalent for home, 0 if neutral).
   For sources not on a points scale (Elo), fit the scale in step 2.
2. Fit one logistic regression per source on CFBD historical games
   (seasons 2021–2025): `P(win) = sigmoid(a + b*diff + c*home)`. Save
   coefficients to `config/model-v1.json`. Fitting is a one-time script
   (`npm run fit`), not part of the weekly job.
3. `my_prob` = simple mean of the per-source probabilities that are available
   that week (SP+, FEI, Elo; FPI if present). If fewer than 2 sources are
   available for a game, skip the game and log a warning.
4. Clamp to [0.02, 0.98].

Vegas comparison: convert the closing spread to a probability with
`sigmoid(spread / 7.0)` style normal approximation (`stdDev ≈ 13.5` points
for CFB). Put the constant in config.

## Model v2 (`src/model/v2.ts`, `model_version = 'v2-qb'`, approved by Drew 2026-11-02)

v1-blend, then a fixed penalty when a team's starting QB is reported out or doubtful.
Logged next to v1 at every snapshot (same market prices, its own rows), so the report
scores the two side by side.

- Starter = the team's season pass-attempt leader (CFBD `/stats/player/season`,
  category passing), if he has >= 40% of the team's attempts. A backup being out does nothing.
- Status = the latest `news_facts` QB fact naming him (name match tolerates transcript
  misspellings), published at or before the snapshot, within 8 days (any time this season
  if stated as season-ending), confidence >= 0.5. A later "available" clears it.
- Shift = 6 points x status weight (out 1.0, doubtful 0.75), converted to logit with
  0.14105/point (mean of v1's SP+ and FPI slopes). Constants in `config/model-v2.json`.
- 6 points is a prior, not a fit. Changing it means a new `model_version`.
- `npm run v2:check` previews this week's penalties; `npm run v2:backtest` re-scores
  logged v1 rows as if v2 had run (rough: uses today's starters).

## Model v3 (`src/model/v3.ts`, `model_version = 'v3-anchor'`, approved by Drew 2026-11-05)

Anchored on the Vegas line; v1 only moves it. Logged next to v1 and v2 at every snapshot.

- `logit(p3) = logit(vegas) + lambda * (logit(v1) / temper - logit(vegas))`. No line posted: tempered v1 alone.
- `temper` undoes v1's fit leak (SP+/FPI/FEI were fit on season-final ratings). Measured on Elo, the
  only source available both ways: slope on season-final Elo / slope on prior-week Elo. Assumes the
  other sources leak about as much.
- `lambda` is fit leave-one-season-out on 2021-2025 with prior-week Elo standing in for the ratings
  model (leak-free). Conservative, since v1 has more sources than Elo.
- `npm run v3:fit` runs the backtest and writes `config/model-v3.json`; it refuses once v3 rows exist.
  `npm run v3:check` re-scores this season's logged v1 rows as v3 (out-of-sample: no 2026 data in the fit).
- First fit (2026-11-05, 3,461 games): temper 1.243, lambda 0.160. Backtest Brier: line 0.1786,
  prior-week Elo 0.1893, blend 0.1786. Leak-free ratings added almost nothing over the line historically.
- v3 does not apply the v2 QB penalty: the line usually prices a known QB absence already.
- The board (`src/board.ts`) shows v1/v2 only; v3 appears in the report.

## Model v4 (`src/model/v4.ts`, `model_version = 'v4-avail'`, approved by Drew 2026-11-05)

v1-blend ratings, adjusted for who is actually available on both teams and for recent coaching changes.
Logged next to v1-v3 at every snapshot; the board shows v4 as "the model" when its rows exist.

- `logit(p4) = logit(v1) + points_to_logit * (lost(opponent) - lost(yes team))`, lost = points of spread.
- Per player, the latest fact (official availability report, article or show; confidence >= 0.5, last 8
  days, or season-long) weighted by status (out 1, doubtful .75, limited .5, questionable .35, probable .1):
  starting QB (season pass-attempt leader) 6 pts, faded 25% per straight week already missed (the ratings
  have partly absorbed it; fixes the UCLA/Iamaleava double count); RB 3 x share of team rushing yards;
  WR/TE 4 x share of receiving yards; defenders 8 x share of team defensive impact (tackles + 2 TFL +
  3 sacks + 2 PD); OL 0.6 each, capped at 2; non-QB total capped at 6. Shares come from CFBD season stats.
- Coaching: a head-coach change in the last 21 days costs 1 pt; coordinator changes are detected and
  listed but weighted 0 until there is evidence. Roles are read from the fact wording (the extraction
  prompt asks for the role first, e.g. "Offensive coordinator X was fired").
- Every number is a prior (`config/model-v4.json`); there is no availability history to fit on yet.
  Changing one after v4 rows exist is a new model_version.
- v4 is not anchored to Vegas (that is v3). The question v4 answers: does knowing who plays beat the
  market before the market has priced it? The `report` snapshot is how that gets measured.
- `npm run v4:check [-- --all]` shows this week's games where v4 moves v1, with every player and points.

## Model v4.1 (`model_version = 'v4.1-avail'`, approved by Drew 2026-11-06)

v4-avail with identical player and coaching weights (`config/model-v4.1.json`); only the sources are layered
(`layeredStatuses` in `src/model/v4.ts`, switched on by the config's `sources` block). Logged next to v1-v4 at
every snapshot; the board shows v4.1 as "the model" when its rows exist.

- An official availability report posted since the team's previous game is the whole truth up to its posting
  time: listed players get the report's status, unlisted players count as available.
- Shows and articles count only when newer than that report (or for teams with no report), and only when at
  least 2 different outlets mention the player; the status used is the one two outlets support (each outlet's
  latest word counts once). A corroborated post-report status overrides the report for that player.
- Why: in week 10 one player's podcast facts flipped between out, questionable and returning daily, and
  single-show claims (Arch Manning probable, Missouri QB Austin Simmons questionable, Harris Seymour out) moved
  v4 though the SEC report listed none of them. Coaching changes are unchanged from v4 (still noisy: the fact
  date is when a show mentioned the change, not when it happened).
- `npm run v4:check -- --v41` previews it.
- No report (2026-12-01, Drew; applies to v4.1 and everything layered on it, v5 to v5.3, as a wrong-data fix): news counts
  only from the team's previous kickoff on (or the 8-day lookback, whichever is later). Season-long statuses stated earlier
  still count. Why: UCLA has no conference report in this feed; two outlets had Ty Dieffenbach out for USC, he played, and
  those pre-USC reports still counted him out for Indiana (6 points, a fake 7-point Indiana edge on the Tuesday snapshot).
  Rows already logged keep what they logged.

## Model v5 (`src/model/v5.ts`, `model_version = 'v5-fused'`, approved by Drew 2026-11-09)

The line, the ratings and the injury layer blended with weights fit on this project's own graded rows.

- `z = a0 + a*logit(vegas) + b*logit(v1)/temper + w(h)*c*injury`; no line posted: `logit(v1)/temper + w(h)*c*injury`.
  `injury` = points the opponent lost to unavailable players minus the yes team's, from v4.1's source-layered
  adjustment. `w(h)` fades the injury term from 1 at >= 72 h before kickoff to 0 at kickoff (`fade` in config):
  the line absorbs injury news during the week, and v2/v4 lost ground at kickoff by counting it twice.
- `npm run v5:fit`: ridge logistic regression on graded v1 Tuesday/pregame rows with a line (not manual, not
  voided), pulled toward the priors in `config/model-v5.json` (v3's anchor weights, v4's points-to-logit) with
  strength `prior_weight`; scored leave-one-week-out next to Kalshi, Vegas, v1 and the priors alone. Writes
  `coefs` and `fitted_at`. Refuses once v5 rows exist: a refit is a new model_version. Until fitted, the snapshot
  logs v1-v4.1 and skips v5 with a warning.
- The injury weight `c` stays at its prior until at least `min_injury_rows` (100) graded rows carry a non-zero injury term;
  the first fit (2026-11-09) had 12 such rows and the data alone put `c` at 3.5x the prior, which is noise.
- `npm run v5:check` previews this week's games with the injury term and its fade weight.
- Reads v4.1's config for the injury layer, so v5 inherits v4.1's "official report first, two outlets otherwise".

## Model v5.1 (`src/model/v51.ts`, `model_version = 'v5.1-fused'`, approved by Drew 2026-11-12)

v5's formula and fitted coefficients (`config/model-v5.1.json` copies them), with the injury term limited to
news the line is unlikely to have priced: from v4.1's adjustment it drops a starting QB who already missed the
team's previous game (CFBD weekly passing), any player already listed out/doubtful for that game (a fact within
10 days before its kickoff, or a season-long status stated before it), and coaching changes reported before it.
Caps are re-applied. Week 11 motivation: v5's edges on USC, Auburn and Michigan came from two- and three-week-old
news (a benching stored as "limited", Kamario Taylor out since October, Oregon's OC fired Oct 24). v5.1 is now the
main model (board and report); v5 keeps logging under "Also logged". Same day: `coachRole` reads "head coach X
fired his coordinator" as a coordinator change (it had been a head-coach change, costing a point); that fix
applies to v4, v4.1, v5 and v5.1 as a wrong-data fix.

## Model v5.2 (`model_version = 'v5.2-fused'`, approved by Drew 2026-11-12)

v5.1's formula, coefficients and fresh-news rule, with the injury layer read through `config/model-v4.2.json`
(`v4.2-avail`: v4.1's weights and layering; an input to v5.2 only, not logged as its own model). Two matching
changes, both behind config flags so v2 to v5.1 behave exactly as before:

- `name_match: "strict"` (`sameNameStrict` in `src/model/v2.ts`). `sameName` called two teammates one player
  whenever they shared a last name and a first initial; the stored facts held nine such pairs on 2026-11-12,
  two of them a starting QB with a non-QB (Oregon's Dante and Dakorien Moore, Vanderbilt's Jared and Jamison
  Curtis). Strict first names must be equal, an initial, a short form (Kam/Kamron) or a one- or two-letter
  misspelling. A bare last name joins a full name only when one player in the team's facts carries it
  (`resolveLoneSurnames`). Stat lookups fall back to "same last name, initial and position group" because the
  stats feed and the roster disagree on first names (Trey / Trevion Cooley). The starting-QB check stays on
  `sameName` in every version.
- `sources.unnamed_outlet: "by_site"`: a fact with no channel is its own outlet, keyed by its site. v4.1 pools
  them into one voice. No stored fact lacks a channel, so this changes nothing today.

Logged on every snapshot beside v5.1. v5.1 is still the main model; switching the board and report to v5.2 is
Drew's call (`DEFAULT_FOCUS_MODELS` in `src/config.ts`, model pick in `src/board.ts`). On the week 11 facts the
two differ for 2 of the teams playing: Washington (a bare "Davis" now counts for Elinneus Davis) and Mississippi
State (Amaree Williams no longer merged with Ayden Williams).

## Model v5.3 (`model_version = 'v5.3-fused'`, approved by Drew 2026-11-23)

v5.2's formula, coefficients and fresh-news rule, with the injury layer read through `config/model-v4.3.json`
(`v4.3-avail`: v4.2 plus a `depth_chart` block; an input to v5.3 only, not logged as its own model). It adds one
thing: a starting QB who lost the job without being hurt (`src/model/v43.ts`).

- Why: week 12 Oklahoma-Texas A&M. About ten outlets had Brady Hart starting over Marcel Reed. The SEC report
  listed Reed "Available" (he was healthy), which the v4.1 layering treats as the whole truth, and the extractor
  had filed the benching under out, unknown, questionable or available by turns. v5.1 and v5.2 saw nothing.
- Facts carry `role` (`starter | benched | competition | none`): a coach's lineup decision, separate from health.
  New column on `news_facts`; the extraction prompt fills it and leaves the status wording alone, so v2 to v5.2
  read the same inputs as before. Official report facts are `none`. Facts stored before 2026-11-23 were tagged by
  `npm run news:role` (QB facts only, a short classification call over `detail`, like `news:gameref`).
- For the team's starting QB (season pass-attempt leader), each outlet's latest word since the team's previous
  game is one vote: benched (he is benched, or another QB is named the starter), competition (the coach has not
  decided), or starter. A vote counts once 2 outlets cast it; the most recently corroborated vote wins, so two
  outlets saying he starts clear a benching. One benched plus one competition outlet is a competition. "Another QB
  will start" corroborates a benching but cannot establish one: at least one outlet must say the starter himself
  was benched (otherwise injury replacements and "if he can't go, the backup starts" counted). Recaps
  (`game_ref` previous) and confidence under 0.5 do not vote. The official report never enters.
- Points: benched 3 (half the 6 for an injured starter), competition 1.5. Priors. The QB item is the larger of
  the health penalty and this; they do not stack.
- The fresh-news rule still applies: a starter who threw no pass in the team's previous game is dropped as
  priced. So v5.3 moves in the first week of a benching, not the second.
- Known gap, not addressed: "starter" is still the season attempt leader, so a new starter getting hurt counts
  for nothing in any version.
- `npm run v4:check -- --v43` previews the layer. Logged on every snapshot beside v5.1 and v5.2.
- **Main model since 2026-11-23 (Drew).** Board, report focus list (`DEFAULT_FOCUS_MODELS`) and the Games tab use
  v5.3; for games logged before it existed the board and Games tab fall back to v5.1. v5.1 and v5.2 move to
  "Also logged, not read". v5.2 had matched v5.1 on every graded game when this was decided. The board's QB flag (`qbFlags`) is unchanged because the report's News check is scored off it.

## Model v6 (`model_version = 'v6-fused'`, approved by Drew 2026-12-07)

v5's formula on a corrected injury layer, refit cleanly. Built from the 2026-12-07 audit (`AUDIT-2026-12-07.md`, items 1-8 and 10).
Logged on every snapshot beside v5.3. **Not the main model**: the board, report focus list and Games tab still read v5.3;
switching is Drew's call (`DEFAULT_FOCUS_MODELS`, model pick in `src/board.ts` and `src/app/page.ts`).

Injury layer `config/model-v4.4.json` (`v4.4-avail`: v4.3's weights, strict names and depth chart; an input to v6 only). `rules: 2`
switches on the second revision of the layering rules; v4 to v4.3 run exactly as before (checked: identical output on all
6,528 logged team-snapshots).

- **Majority status.** The status used is the most severe one more than half of the outlets support (still at least 2
  outlets). v4.1 took the second most severe outlet however many spoke: 25 outlets on UCLA's QB before USC, 4 saying out,
  read as out, 6 points; he threw 35 passes.
- **Official Out holds.** Shows and articles after a report can add to it or lower a Questionable; they cannot lower an Out.
- **Season-long Out is cleared** when the team's latest official report after it does not list him Out, or 2 outlets have
  since called him available or returning (recaps count here). Texas: Richard Wesley, "out for the season" on two shows, played.
- **Same outlet, two statuses, same instant**: the more severe, not row order.
- **Game hours** (`sources.game_hours: 4`, found in the replay, not in the audit): news posted within 4 hours after the
  previous kickoff is about that game. Oklahoma State's QB was "questionable" in two stories an hour into the Arizona State
  game, played, and counted against Kansas.
- **Coaching changes** are dated by their first mention this season, per coach and direction (leaving or arriving); entries
  of one role and direction whose mentions run into each other are one story (a misspelled name, the next interim, the
  permanent hire). Florida State's Nov 1 firing had been "recent" through December. `coachRoleStrict` needs the title to
  belong to the named coach: "position coach fired by head coach X", "DC hired as Cincinnati's head coach" and "Coach X has
  not named a starter" are not head-coach changes. A change older than the coaching facts (they start 2026-11-01) is dated
  by the first time it came up.
- **January** belongs to the season that started the previous July (`seasonStartIso`).
- **Depth chart**: one benched plus one undecided outlet, both after two called him the starter, is an open job.
- **Fresh-news filter** (`alreadyOutLatest`): each outlet's latest word before the previous game (one outlet still saying
  out or doubtful is enough, on purpose: dropping an item only moves the model toward the line), and an official report for
  that game is the whole truth. v5.1's filter said yes on any single fact, even one taken back the next day.

Fit (`npm run v6:fit`, `config/model-v6.json`; `-- --dry-run` writes nothing, `--diff` lists the rows that separate it from v5.3):

- `sigmoid(a*logit(vegas) + b*logit(v1)/temper + w(h)*c*injury)`. `symmetric`: no intercept, and v1 enters as the mean of
  the two mirror markets' logits (`symmetricV1`), so a game's two markets sum to 1.
- One ticker per game, every scheduled snapshot, each game weighing 1 in all. v5's fit counted each game about three times.
- `c` prior 0.1182 = 4*phi(0)/13.5: an injury point moves the model like a point of the line at pick'em (v5's 0.14105 moved
  it like 1.3 to 1.5). Held at the prior until `min_injury_rows` (100) games carry a term. temper and the fade are v5's.
- First fit (2026-12-07, 815 rows, 330 games, weeks 9-14): a 0.8393, b 0.1615 (priors 0.8401, 0.1599), c held (61 games
  carry a term; freed, the data says 0.07). Leave-one-week-out Brier: v6 0.1846, priors alone 0.1845, v5.3's weights on its
  own layer replayed 0.1844, Kalshi 0.1840, Vegas 0.1845, v1 0.1890. **The clean refit lands on the priors, and v6 does not
  score better than v5.3 on this season's rows.** On the 79 Tuesday games v5.3 logged: v6 0.1783, v5.3 0.1736, Kalshi 0.1761;
  that gap is three games (Tulane-North Texas, same 6 points at the smaller c; UCLA-USC, where v5.3 had the QB wrongly out
  and UCLA lost; LSU-Texas). On the 61 games with an injury term, v6 with and without the term score the same (0.1819, 0.1820).
  The fixes make the inputs right; whether the injury term is worth anything is still unmeasured.
- In the replay the layer puts points on 271 team-snapshots (v4.3: 317) and coaching changes are 7% of them (17%).
- `npm run v6:check` previews this week; `npm run v4:check -- --v44` shows the layer.

### Control `v6-no-news` (`model_version = 'v6-no-news'`, kept by Drew 2026-12-16)

v6-fused with the injury term set to zero: same coefficients (`config/model-v6.json`), same symmetric v1, same line. Logged
beside v6 at every snapshot that logs v6. Not a candidate model: it exists so v6 minus v6-no-news on the same games measures
what the injury layer is worth, which the v6 fit could not say (0.1819 with, 0.1820 without on 61 games). Identical to v6 when
neither team has an injury term, and at kickoff, when the fade is zero; compare on games where the two differ. Read as
"Also logged", never as the model.

## Points model (`src/model/points.ts`, `cfb-points-v1` and `cbb-points-v1`, kept by Drew 2026-12-16)

Projects each team's score, independent of the market: no spread, total, Kalshi price, rating source or injury goes in. One
file serves both sports. Its output goes to `forecast_research` (below), never to `forecasts`, so no Brier table, board
column or model pick reads it.

- Per team: attack and allowance (points above league average scored and given up), from this season's finished games before
  the snapshot. Alternating ridge least squares, 16 passes, shrunk toward average by a prior of 3 games (basketball 5).
  Refit from scratch at every snapshot; no config file, nothing stored but the inputs on each row.
- Football works in points per game (the feed has no drive counts) and uses only games between two SP+-rated teams.
  Basketball works in points per possession times a projected pace, skipping games outside 35 to 140 possessions.
- Home advantage is fixed, not fit: 2.5 points (basketball 3), split between the teams, 0 on a neutral field.
- No projection when either team has fewer than 3 games, or when the game itself is already among the finished ones.
- `probabilities`: normal around the projection, margin sd 16.1 (basketball 11.75), total sd 16.4 (17)
  (`POINTS_SD`, the model's own backtest error), with a push share on
  whole-number lines. Gives home win, home cover against the Vegas spread, and over/under against the book total.
- Every constant is in the code and is a prior. Changing one after rows exist needs a new version string (`pointVersion` in
  `src/research.ts`).
- **Backtest (2026-12-16, `npm run points:backtest -- --sport cfb|cbb [--grid]`, reads only):** walk-forward by day, against
  the closing line. **It does not beat the book in either sport.** Football, 3,207 games 2021-2026: margin MAE 12.76 (line
  12.06), total 13.01 (book 12.39), win Brier 0.1950 (line 0.1829). Basketball, 29,641 games 2021-2027: margin 9.25 (8.83),
  total 13.41 (12.94), win Brier 0.1896 (0.1826). Worse than the book in every season.
  - Best weight on the model over the book: football spread 0.01 (se 0.05), total -0.12 (0.06); basketball spread 0.09 (0.02),
    total -0.01 (0.02). Blending it in improved no out-of-season error by 0.01 points.
  - Its cover and over probabilities are noise against a posted number (Brier 0.260 to 0.264, a coin flip is 0.250). Football
    said 76% and was right 51%. Do not read them as edges.
  - The one positive slice, basketball spreads 10+ points off the line (54.9% of 884), is two seasons (2022, 2026); the other
    five ran 46.5% to 53.2%. One of 16 slices looked at.
  - Sds widened the same day, before any row existed (Drew; same version string): they had been 13.5 and 16 in football, 10.95 and 15 in
    basketball, narrower than the model's error. Cover and over Briers improved by 0.001 to 0.005; win Brier got worse by 0.0002
    and 0.0005, because the shrunken margins are already cautious. Priors and home points are close to the best of those tried; nothing in the grid closes the gap.
- It can disagree with the main model on the same game: on 2026-12-16 v5.3 had Texas 90% over Boise State while this had
  Texas by 10.5 (about 78%) and Vegas had 19.

### Research records (`src/research.ts`, both sports, 2026-12-16)

Two append-only tables (triggers refuse update and delete), created by `openDb` in each project's own database and written
inside the snapshot's transaction, so an error here fails the snapshot.

- `forecast_research`: one row per game and snapshot kind (never `manual`), tied to the main model's forecast row (v5.3-fused;
  basketball v2-anchor). Freezes what the board would have picked then: team, tag, cost (ask plus fee), fee, net value; the
  points projection and its probabilities; the book and its total; the inputs as JSON (ratings, starters, injury items,
  ids of the facts in hand, scoring config); and `news`, the health of the extraction job.
- `price_checks`: at each pregame run, every Kalshi quote for a game starting within 90 minutes, when both sides exist and
  are within 5 cents. Taken on every run, also for games that already have their pregame row, so later ones get nearer the close.
- News health (`newsHealth`) reads `data/jobs.log`: "credit balance", "job failed", "stale" (no success in 3 hours) or
  "unverified". The snapshot still runs and warns. Added the week the API balance ran out (2026-12-15 and 16).
- `scorecard`, `researchReport`, `summary` and `describeProjection` grade and describe these rows: paper entries on Edge
  picks, closing line value (last valid midpoint in the final 30 minutes minus cost), score and total errors against the
  book. **Nothing calls them yet**: no report, page or command shows this table.
- `replayClock`: `v5:fit` and `v6:fit` now see only facts already extracted at each snapshot's time. The stored v5 and v6
  coefficients were fit before this.
- Neither table is in the public or private feed. Paper records only: no order code.

## Spread model m1 (`src/model/m1.ts`, `model_version = 'm1-margin'`, approved by Drew 2026-11-22)

A point-spread model trained on final scoring margins (not a win probability turned into points). Rows go to
`spread_forecasts` (append-only, home perspective, one per game per snapshot, unique per game/kind/model for
non-manual kinds), logged by every snapshot once fitted; until then the snapshot warns and skips it.

- `m1 = v + lambda * (r - v) + w(h) * k * injury`, home margin. `v` = -Vegas spread. `r` = mean over SP+, FPI, FEI,
  Elo of a least-squares line `a + b * rating diff + c * home` per source, divided by `temper`. No line: `r + injury`.
- `npm run m1:fit` (needs CFBD + FEI, so it runs on the Mac): lines on 2021-2025 (SP+/FPI/FEI season-final, Elo
  prior-week), temper = Elo slope season-final / prior-week, lambda = least squares on (actual - line) vs
  (ratings - line) with out-of-fold prior-week Elo as the ratings (leak-free, conservative, as in v3). Prints
  leave-one-season-out MAE for line / Elo / blend and the against-the-spread record. Refuses once m1 rows exist.
- injury = v5.1's fresh-news points (away lost minus home lost), `injury_scale` 1 (a prior: they are already
  points), faded to 0 at kickoff like v5.
- `npm run m1:check`: m1 on this season's finished games (out of sample; no injury term), MAE vs Vegas and vs
  v5.1 turned into points, ATS record when |m1 - Vegas| >= `ats_min_gap` (2), plus this week's m1 vs Vegas.
- The weekly report adds a "Spread model" section (MAE, RMSE, ATS record; break-even 52.4% at -110). Graded:
  finished games, snapshot before kickoff, no void on that game and snapshot kind.
- Board "Spread" column: m1's line for the backed team when it has a row, otherwise the main model's probability
  as points (sd 13.5), with the Vegas spread and the gap. Forecast Desk Games tab: "Show spreads" toggle; m1 column.
- `npm run kalshi:series`: read-only `GET /series?category=Sports` search; samples open markets only for spread/total
  series, one request a second (the first version sampled all ~150 series and hit 429s). Kalshi spread markets are
  not logged; adding them is a separate decision.
- First fit (2026-11-22, 3,461 games): temper 1.031, lambda 0.047. Leave-one-season-out MAE: line 12.13, prior-week
  Elo 12.92, blend 12.14; m1 never moved 2 points off the line. m1:check on 2026: Tuesday MAE m1 12.56 vs Vegas 12.54
  (246 games). In practice m1 is the Vegas line. Kalshi lists full-game spreads as `KXNCAAFSPREAD` ("X wins by over
  N.5", several strikes per game), plus `KXNCAAFTOTAL`, `KXNCAAFWINMARGIN`, and half/quarter spreads.

### Fact timing (`game_ref`, 2026-11-09)

The extractor tags every fact with which game it is about: `upcoming`, `previous` (a recap of a game already
played: "left in the third quarter", "played through it"), `season`, or `unknown`. v2, v4, v4.1, v5 and the News
check ignore `previous` facts. Facts stored before 2026-11-09 have `game_ref` NULL and still count until `npm run news:gameref` tags them: official-report facts directly from their scope, the rest by a short classification call over their `detail` text (`classifyGameRefs`). Official
availability-report facts are `upcoming` (or `season` when exempt-Out). Drew approved applying this to the
existing versions too: it removes wrong data rather than changing what the models do with right data.

2026-11-30: the extraction prompt also tells the model to skip a preview's retelling of an earlier meeting between the teams
and to return only players on this season's team. A USA TODAY SEC title game preview had recalled the 2024 game (Carson
Beck hurt, Gunner Stockton in relief) and it was stored as a current season-ending Georgia QB fact; that row (16143) was
tagged `previous` by hand. Same reasoning: it removes wrong data.

### `report` snapshot (Wednesday evening)

`npm run snapshot:report`: the same markets as Tuesday, re-priced after the SEC's initial availability report
is ingested (cron 19:40-21:40 CT Wednesday; first run after the report writes, later runs are no-ops via the
unique index). Writes nothing unless an official report was stored in the last 24 hours. Comparing Tuesday ->
report -> pregame Kalshi moves against v4 shows whether Kalshi lags official news.

### `friday` snapshot (Friday evening, approved by Drew 2026-11-23)

`npm run snapshot:friday` (cron Fri 19:40 CT, after the SEC's 19:10 update is ingested): the week's games that have
not kicked off, re-priced with every model, `snapshot_kind = 'friday'`. Why: most lineup and injury news lands
Thursday and Friday, after the Wednesday `report` snapshot, and by `pregame` the v5 family has faded its injury
term to zero (week 12: the Reed benching was corroborated Friday 5pm and no snapshot weighted it). Scored like
any other kind. Note the v5 fade is unchanged: about 20 hours before a Saturday kickoff the injury term counts at
roughly 0.25 to 0.35, so v5.x moves a little here; v4.x (no fade) and the Friday-to-pregame Kalshi move are the
cleaner read on whether Friday news is priced. One run per week: reruns are no-ops via the unique index.

### Bowls and the playoff (approved by Drew 2026-12-07)

Logged like any other week, with every model as it is. No model, weight or window was changed for them.

- `postseason_type` in `config/cfbd.json`: the live schedule (`cfbd.games`) is the regular season plus CFBD's postseason
  feed, a second call. Without the key nothing changes. The fit scripts (`historical`) stay regular season only.
- CFBD files every bowl and playoff game under "postseason week 1". They get this project's own week numbers
  (`withPostseasonWeeks` in `src/season.ts`): weeks run Tuesday 10:00 UTC to the next, counted on from the regular season's
  last FBS game. 2026: week 16 is Dec 15 to 21, week 17 Dec 22 to 28, week 18 Dec 29 to Jan 4, and so on through the title
  game. A postseason game played before that first Tuesday shares week 15. Ratings, lines, the week pointer and the `games`
  table all use these numbers; the `postseason` flag on a game row is set by the fetch and never stored.
- `cfbd.lines(season, week)` adds the postseason feed's lines for that week's bowls (one more call).
- `ratings`: Elo is asked for by week through the first bowl week, then as "latest" (CFBD's Elo weeks stop with the regular season).
- Scheduled snapshots (`tuesday`, `report`, `friday`) leave a game more than 8 days out for a later run (`tooEarlyFor`, the
  same bound resolve voids at). A Tuesday whose next game is two weeks off logs nothing and the next Tuesday logs it. This
  also settles audit item 14: week 1's Labor Day games are logged on the second Tuesday instead of being logged early and voided.
- QB weeks missed (`loadV4Inputs`): in a bowl week the newest "week" is every pass thrown in the postseason so far, then the
  regular season's last three weeks. A bowl team's previous game is found however long ago it was.
- `snapshot:pregame` runs every 30 minutes every day (the live crontab already did; `cron.example`, `src/scheduler.ts` and
  the tracker now say so, and the tracker counts a game missed on any day of the week).
- `report` still needs an SEC availability report from the last 24 hours, so it will usually write nothing in December.
- FCS playoff games and the Celebration Bowl map to their Kalshi markets and are skipped: no ratings.
- `npm run export` now includes the team's bowl or playoff game.
- Known weak spots, left alone: the injury layer was built for a weekly rhythm. News older than 8 days at a snapshot counts
  only when stated season-long, so an opt-out or portal entry announced three weeks before a bowl can drop out; first-half
  suspensions are stored as "out"; `resolve` runs Sunday and Monday, so a Tuesday bowl is graded five days later. Bowl rows
  are scored with everything else; the report has no separate postseason table.
- Dry check on a copy of the database (2026-12-07): all 92 open Kalshi markets mapped, 82 priced (Army-Navy and 40 bowl and
  first-round games, a line on every one), 10 FCS markets skipped.

## Jobs (`npm run <name>`)

| Job        | When (America/Chicago)          | Does |
|------------|----------------------------------|------|
| `ratings`  | Tue 06:00, re-pulled Tue 12:00 and Wed 06:00 | Pull SP+, Elo, FPI from CFBD; scrape FEI (same-day reruns read the cached page); upsert `ratings`. The re-pulls catch sources that post late (2026-11-24: SP+ had not updated by Tuesday's snapshot) and feed the report, Friday and pregame snapshots; Tuesday rows keep what they logged |
| `snapshot:tuesday` | Tue 07:00, retry Tue 12:30 | Pull games + lines + Kalshi markets for the week; write one `forecasts` row per market, `snapshot_kind='tuesday'` |
| `snapshot:friday`  | Fri 19:40                | Same markets as Tuesday that have not kicked off, `snapshot_kind='friday'` |
| `snapshot:pregame` | every 30 min, every day  | For games kicking off in the next 90 min with no `pregame` row yet, write a `pregame` row |
| `resolve`  | Sun 06:00 and Mon 06:00          | Pull completed games; fill `outcome` + `resolved_at` on all pending rows. Rows that can't be graded fairly (game cancelled, moved to another week, dropped by CFBD, or a pregame row whose kickoff later moved) go to `forecast_voids` instead (rules in `src/grading.ts`) |
| `report`   | Mon 06:30                        | Score everything resolved; write `reports/YYYY-WW.md` |

Reliability notes (2026-11-12):
- The week pointer (`currentWeek`) and the pregame "anything soon?" check look at
  games with an FBS team only. The CFBD feed carries every division.
- `ratings` fetches SP+, Elo and FPI fresh, never from the cache, and warns when a
  source is identical to the week before (week 10 ran on week 9's SP+). The
  tracker shows the same warning.
- Pregame only (Drew, 2026-11-25): when CFBD fails, the "anything kicking off soon?" check uses the
  cached schedule if it is under 24 h old, with a warning, instead of failing (22 transient pregame failures
  by week 13, none of which missed a game). A game that is due still needs CFBD's lines, so that run fails
  loud as before. Every other job and schedule read still fails on a CFBD error.
- A Kalshi market with a valid team name, no CFBD game, and a date more than 36 h
  after the snapshot week's last kickoff (next week's title games or FCS playoffs
  before CFBD lists them, bowls) is skipped with a warning. Any other unmapped
  market still fails the snapshot. (2026-11-28: the bound was the season's last
  game, Army-Navy, so the Dec 4-5 markets failed every pregame run from 10:30 AM
  CT and 49 week 13 games got no pregame row. Missed pregame rows are not
  backfilled; those games keep their Tuesday and Friday rows.)
- Home/away swaps (2026-12-03): CFBD moved the neutral-site Big Ten title game from UCLA-home to Indiana-home
  after the Tuesday snapshot. Bovada's line stayed written for UCLA-home (+14) while DraftKings flipped (-14), and
  Bovada wins the provider priority, so the Wednesday `report` rows logged Indiana as a 14-point underdog (board:
  "UCLA +65"). Now a stored game keeps its first orientation (`keepOrientation` in `src/db.ts`, points swapped
  too), lines are turned to it, and when books disagree on the favorite by 6+ points the snapshot keeps the book
  that agrees with the Kalshi favorite and warns (`isFlippedLine` / `resolveFlippedLine` in `src/sources/cfbd.ts`).
  The game row was turned back to UCLA-home by hand (backup `data/forecasts.backup-2026-12-03.db`).
- The tracker warns when `news:extract` or `news:availability` fails three times
  in a row, and when any other job's latest run failed.
- Audit 2026-12-07 (`AUDIT-2026-12-07.md` lists what was fixed and what is still open, including model-logic
  findings that need Drew's decision). Fixed that day: a Kalshi market for a real team with no CFBD game within 4
  days of the market date is skipped with a warning (the Celebration Bowl sits inside Army-Navy week and would have
  failed its snapshots; only with the week bound, so a market a day or two off a real game still fails); roster
  rule 5 in `src/players.ts` (first name equal + last-name consonant skeleton within one edit + one candidate + no
  position conflict: "Trevor Guzby" is Trevor Goosby); the board and the picks line lookup leave out voided rows;
  `news:extract` defaults to Haiku (`NEWS_MODEL`), as the cron runs it.

Every job is idempotent: re-running it in the same window must not create
duplicate rows (enforce with a UNIQUE index on
`(game_id, ticker, snapshot_kind, model_version)` for non-manual kinds).

Snapshot guards (2026-12-08, audit items 11 to 13; times in `src/schedule.ts`, America/Chicago):
- **Windows.** `tuesday` is written only Tuesday 07:00 to 13:00, `report` Wednesday 19:30 to 23:00, `friday` Friday
  19:30 to 23:00. Cron fires at the start; the rest is room for one rerun after a failure (Tuesday's reaches past the
  12:00 ratings re-pull, and cron retries `snapshot:tuesday` at 12:30: a no-op when the 07:00 run wrote, since a game
  with Tuesday rows gets no more). Outside its window the run is refused before anything is fetched: exit 2, nothing written,
  not recorded as a failed job. `npm run snapshot:<kind> -- --force` prices that kind's games anyway and stores the
  rows as `manual` (job name `snapshot:manual`), so they are never scored. Weeks 9 and 12 have Tuesday rows written by
  hand at 1:34 and 1:48 PM; they stay as logged.
- **Ratings from this week's pull.** `tuesday`, `report` and `friday` write nothing when the week's ratings were last
  pulled before this week's Tuesday 06:00 pull (week 13: that pull failed and the snapshot priced 69 games on a
  Saturday-night preview's ratings). Fix: `npm run ratings`, then the snapshot again inside its window. `pregame`
  logs on them with a warning, because a pregame row cannot be retaken; so do manual rows. A missed re-pull (Tue
  12:00, Wed 06:00) is a warning for every kind. A pull counts as due 30 minutes after its scheduled time.
- **One snapshot per game and kind.** A game that already has a row of a non-manual kind gets no more rows of that
  kind, whatever the model or ticker. The unique index only stops the same model twice, so a rerun used to add rows
  for a model added since at the rerun's time and prices (one game: App State-Georgia State, week 10 pregame, v4.1
  rows 30 minutes after the rest). A new model's first rows of a kind come at the next snapshot of that kind.

### `export` (on demand; Drew's season book runs it)

`npm run export -- --team Texas --out <file.json>` (`scripts/export.ts`, math in `src/projection.ts`): the team's remaining
regular-season games with win probability and a projected score, for `~/Desktop/Home/stat-dash` (`npm run forecast` there).
Writes no rows. Since 2026-12-16: probability = latest scheduled v5.3-fused row for the game if logged (v4-avail before), else
v1-blend on the latest ratings week. Margin and total = the points model (`cfb-points-v1`); without a projection, margin = sd 13.5
normal quantile of v1's probability and total = SP+ off + opp SP+ def - national average, both sides (checked 2026-11-05 on 96
posted totals: bias -0.2, MAE 4.1). The Vegas total is shown for comparison only. Probability and score come from different
models, so they need not agree. Exports probabilities and scores only, never FEI numbers.

### `app` (on demand): Forecast Desk

`npm run app`, then http://localhost:3300 (`APP_PORT` to change). A local web page over the same database
(`src/app/server.ts`, queries in `src/app/data.ts`, page in `src/app/page.ts`). Listens on 127.0.0.1 only.
Tabs: Board (the tracker page), Games (every model, Kalshi and Vegas at each snapshot for one game, plus that
game's availability news), News (facts by team, recaps hidden, SEC filter), Health & actions (job runs from
data/jobs.log, caffeinate and cron checks, counts). Its only actions are the fixed npm/git commands in `ACTIONS`
(preview = ratings + snapshot:manual + tracker; grade = resolve + tracker; tracker; git pull --ff-only), one at
a time, POSTs from other origins refused, and only for the owner (see Data feed: view-only sharing). It writes nothing itself and has no order or Kalshi-auth code.
Plain-language help (2026-12-12, `src/app/help.ts`): the server adds one glossary and a small script to the football page, the basketball page
and the embedded tracker, so every matching column heading, tile label and status pill explains itself on hover, focus or tap. New column or
pill: add its words to the glossary. Game pages open with an at-a-glance summary of the latest scheduled look (model, Kalshi, Vegas, and one
sentence on whether they agree); older football models sit behind "Show older models". The public tracker page is not touched.
Board restyle (2026-12-12, `src/board.ts`, shell in `src/tracker.ts`): each game has a win-chance line (0 to 100%, model dot, Kalshi bar, Vegas diamond, the edge shaded between), the tag sits beside the team name, and a week with nothing behind the remembered filter opens on All games. `renderBoard` is shared with the public page, so the next `npm run publish` carries the new look there.
Games tab restyle (2026-12-12, `src/app/page.ts`): the list is grouped by day with scores and has earlier/later week arrows (shown only where `/api/games?week=` answers, so not on the shared copy); a game opens with a scoreboard header, and "How it moved" has a line chart of the main model, Kalshi and Vegas at each scheduled look (`moveChart`) above the table.
News tab restyle (2026-12-12): each team lists one entry per player, his latest report with the earlier ones behind "N earlier reports", worst status first; the team line counts players out or doubtful, questionable and back; chips filter by those groups. The helpers (`nplayers`, `nplayer`, `nchips`) are the same text in the football page (`src/app/page.ts`) and the basketball page (`src/app/page.html`): change both.
Picks tab restyle (2026-12-12, `src/app/page.ts`): summary tiles for all sources; the leaderboard shows each source's win rate against the spread as a dot on a 20% to 80% line with the range it could really be (95% Wilson interval, `wilson`) and a mark at the 52.4% break-even; it can be ordered by most picks or best against the spread (10+ spread picks). Recent picks are one entry each with Won / Lost / Not graded chips; an empty window names the latest stored pick (`latest` in `picksView`) and offers the last stored week. Grading is unchanged.
Results view restyle (2026-12-13, `src/results.ts`, part of the tracker, so shared with the public page at the next `npm run publish`): the Kalshi and Vegas tiles say how far the model is ahead or behind; "Each forecaster against Kalshi" (`buildVersus`) compares every model, and the Vegas line, with Kalshi on the games that model logged (Tuesday rows, one market per game, rows with a Kalshi price), as a dot with the 95% range of the gap (paired difference in squared error), older models behind a disclosure; the by-week chart opens on the markets plus the read models (choice remembered per browser, key `tracker-lines-2`) and has a week table with "Model ahead by" (for weeks before the main model existed, the newest earlier version that logged, tagged); calibration dots are sized by picks and the table sits beside the chart. Scoring is unchanged. Thin weeks (2026-12-14, Drew): a week with fewer than 10 graded games (`THIN_WEEK_GAMES`; Army-Navy alone in week 15, the playoff's last rounds) is left off the by-week chart, where one game set the scale for every other week, and its table row is muted and tagged "not charted". It still counts in every season score: dropping it moved the season Brier by about 0.001 and the gap to Kalshi by nothing, so it stays in.
Health tab restyle (2026-12-13, `src/app/page.ts`): a summary line ("Everything is running" or the list of things that need a look: keep-awake off, no crontab lines, a job whose last run failed, a job quiet past its limit), tiles, one entry per job with a plain name, its schedule and a Working / Last run failed / Quiet for a while pill (names, schedules and quiet limits in `HJOB`: 2 h for pregame, 3 h for news:extract, 8.5 days for the weekly jobs; a new job needs a line there), an All jobs / Needs a look filter, and each action button with a sentence on what it does (`HACT`). `/api/health` is unchanged.
Football / Basketball switch in the header (2026-12-12): `/cbb` is the college basketball screen, read-only views of `../cbb-forecast-log/data/cbb.db`
(page and queries live in that project's `src/app/`; see its CLAUDE.md). `CBB_DB_PATH` overrides the file.
Phone access: Tailscale on the Mac and phone, then `tailscale serve --bg 3300` publishes it inside the tailnet
only (HTTPS at the Mac's tailnet name); the app itself stays bound to 127.0.0.1. Two crontab `@reboot` lines (added 2026-11-30;
there were none before, whatever this file said) start `caffeinate -is` and `npm run -s app` (output to `data/app.log`)
after a restart. If either is missing after a reboot, run `npm run app` and `nohup caffeinate -is >/dev/null 2>&1 &` by hand.

### `share`: private hosted copy (2026-12-12, for Nick; Drew did not want to share the Mac over Tailscale)

`npm run share` (`scripts/share.ts`) reads every view from the running app and writes `data/share/`: the two pages, the
tracker, and one JSON file per API view (`d/<url with _>.json`); a small script added to each page turns its `/api/...`
requests into those files, removes the Health tab and shows when the copy was made. Basketball game pages cover the last
14 days; every board date, all teams, news and results are kept. `-- --deploy` uploads it with `wrangler pages deploy` to
`https://$SHARE_PROJECT.pages.dev`, which sits behind Cloudflare Access (email one-time PIN). **It holds private data
(news facts, CBBD-derived team pages), so it only goes to a locked site**: `isLocked` asks the site for a file without
logging in and the upload is refused unless Cloudflare answers with its login redirect. `-- --first` uploads a placeholder
only, so the login can be switched on before any data exists there. Setup steps: README "Private shared site". Token and
account ID live in `.env` (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SHARE_PROJECT`, and `SHARE_SITE` when Cloudflare
added a suffix to the address); Drew enters them, never Claude.
**Data for AI** (2026-12-12, Drew: "Yes, build it"): the copy also carries `/data` (a download page linked from the header),
`data.json` (about 300 KB: an `about` note, this week's football games with every snapshot, 4 days of football news, football
results, basketball boards for today and tomorrow, 3 days of basketball news, results, team ratings) and `feed/*.json` (the
private feed files, `facts.json` included). All behind the same login. Allowed emails are set in Cloudflare (Zero Trust >
Access controls > Policies > "Cloudflare Pages Preview URLs"), which covers the main address and previews through one application.
`node scripts/share-preview.js` serves the copy at http://localhost:3312 the way Pages does.

### `publish`: shareable page (cron, or on demand)

`npm run publish` (`scripts/publish.ts`) renders the tracker in public mode (`renderTracker(..., { public: true })`: board and
results only; no warnings, job runs, news sources or auto-refresh) and pushes it to the site's `main` branch as `cfb/index.html`,
served by GitHub Pages at https://drewsaenz.github.io/cfb/ (the repo is public, so anyone with the link can see it). It works in a
dedicated worktree at `data/pages` on `origin/main`, so the checked-out branch is untouched; a page identical to the last one
pushes nothing. `-- --dry` writes `reports/public.html` only. The page shows model probabilities, Kalshi, Vegas and scores,
never raw ratings, so no FEI numbers leave the Mac. Under 600px wide the board turns into one card per game and chart labels scale up; tapping a chart point shows its value (the local tracker gets the same layout).

### Data feed (`src/feed.ts`, 2026-12-11, for Drew's friend Nick)

JSON for other people's code. Tables are columnar (`{ columns, rows }`); manual rows left out; probabilities rounded to 4 places.

- **Public**, written by `npm run publish` to `cfb/data/` on the site: `index.json` (what each file is, models and when each
  started), `games.json`, `forecasts.json` (every scheduled row with yes_team, Kalshi bid/ask, Vegas, outcome, void_reason),
  `spreads.json` (m1), `results.json` (Brier/log loss per model and kind, season and by week, one market per game, no voids).
  https://drewsaenz.github.io/cfb/data/index.json. Publish skips the push when only timestamps would change.
- **Private**, Forecast Desk `/api/feed/<file>` (live, same files) plus `facts.json`: the last 60 days of `news_facts` (team,
  player, status, game_ref, role, source channel and title, the one-line detail). Never published.
- Never in either: raw ratings (FEI terms), transcript or article text beyond a fact's detail, keys, the OTF cookie.

**View-only sharing.** `viewer()` in `src/app/server.ts`: requests through `tailscale serve` carry `Tailscale-User-Login` and
`X-Forwarded-For`. Actions (POST /api/run/*) are allowed only for a login in `APP_OWNERS` (comma-separated, in `.env`; the app
loads `.env` at start) or a direct request on the Mac (no proxy headers). Anyone else, including people the Mac is shared with
in the Tailscale admin console, sees every tab and the feed but no action buttons (POST refused 403). The Health tab shows the
Tailscale login it sees, which is the value for `APP_OWNERS`. Until `APP_OWNERS` is set, Drew's phone is view-only too.

### `power` (on demand)

`npm run power -- [--week N] [--out <file.json>]` (`scripts/power.ts`): every rated team's expected margin, in points, against an
FBS-average team on a neutral field, ranked, with record and movement since the previous ratings week. v1 per-source
probabilities (opponent = each source's mean rating, home = 0) averaged unclamped, tempered by v3's divisor, then the sd 13.5
normal quantile. No line, no availability. Reads only: no rows, no model_version. Exports the blended rating only, never FEI numbers.

### Which models to read (Drew, 2026-11-09)

Read three: **v5.3-fused** (main model; v5-fused until 2026-11-12, v5.1-fused until 2026-11-23), **v3-anchor** (market baseline), **v1-blend** (raw-ratings check). The others
(v2, v4, v4.1, v6-no-news) keep logging but are not read. The weekly report puts the three first, summarizes only them, and
scores the rest (v6-fused included, until Drew switches to it) below an "Also logged, not read" divider (`focus_models` in config/scoring.json overrides the
default list in `src/config.ts`). The tracker board shows v5 as "the model" once its rows exist.

## Scoring (`src/score.ts`)

Compute per `snapshot_kind` and per `model_version`, over resolved,
non-manual rows:

1. **Brier score** for `my_prob`, `market_mid`, and `vegas_prob`, side by side.
   Lower is better. Also report log loss.
2. **Calibration table** in 10% bins: predicted vs observed frequency, with N.
3. **Hypothetical P&L** per row, 1 contract, only when `|my_prob - market_mid| >= EDGE_MIN` (config, start 0.05):
   - Taker: buy YES at `yes_ask` (or NO at `100 - yes_bid`), fee =
     `ceil(0.07 * P * (1 - P) * 100)/100` dollars with P in dollars, rounded
     up to the cent per Kalshi's schedule.
   - Maker: assume fill at `yes_bid` (or `100 - yes_ask` for NO), fee = 0.
     Flag that maker fills are not guaranteed.
   Report total P&L, ROI on amount risked, and count of qualifying rows.
4. **Edge decay**: Brier for `tuesday` vs `pregame` rows on the same games.

**One row per game (2026-11-12).** Kalshi lists a market for each team, and the
two are mirror images. `onePerGame` keeps the alphabetically first ticker per
(game, snapshot kind, model) before anything is scored, in the report and in the
tracker's results view. Both markets are still logged. Before this, every N,
calibration count and P&L figure counted each game twice.

**Board picks only (2026-12-16).** The P&L in the report and the results view now follows the board: one YES on the side the
model likes more, and only when its tag is Edge (`boardScores`, `chooseOffer`). `tagFor` (moved here from `src/board.ts`) needs
the gap at `edge_min`, no Vegas disagreement of `news_gap_min`, a quote within 5 cents, and a probability above the ask plus
the taker fee. The board shows that net value in cents under the edge. P&L figures are not comparable with reports before this
date. Accuracy still uses the one stable ticker per game. Comparisons with Kalshi, Vegas and Polymarket are matched: the model
is scored on the games where that price exists. Voided rows are left out of the report, and `resolve` voids a row whose
snapshot is at or after the game's (revised) kickoff.

## Report format (`reports/YYYY-WW.md`)

Short. One table per section above, then a 3-line plain-English summary:
is my Brier better than the market's, is the gap shrinking by kickoff, and
would maker-only trading on the EDGE_MIN filter have been profitable.
No charts in v1.

## Project layout

```
cfb-forecast-log/
  CLAUDE.md
  package.json
  config/
    model-v1.json        # fitted coefficients
    team-aliases.json    # FEI/Kalshi name → CFBD name
    kalshi.json          # confirmed series ticker
  db/schema.sql
  data/                  # forecasts.db, cache/  (gitignored)
  reports/               # gitignored
  src/
    sources/cfbd.ts
    sources/fei.ts
    sources/kalshi.ts
    model/v1.ts
    jobs/*.ts
    score.ts
    db.ts
  scripts/fit.ts
```

## Environment

```
CFBD_API_KEY=
FEI_USER_AGENT="cfb-forecast-log (personal research; drew@tagstrategies.co)"
TZ=America/Chicago
```

## Definition of done for v1

- `npm run ratings && npm run snapshot:tuesday` runs clean for the current
  week and writes one row per Kalshi NCAAF game market.
- `npm run resolve && npm run report` after the weekend produces a report
  with all three Brier scores and the calibration table.
- Re-running any job twice produces zero duplicate rows.
- No code path can place an order.

## Things to ask Drew before doing

- Changing any constant in `config/` after the first snapshot has been written.
- Adding a new rating source (needs a new `model_version`).
- Anything touching Kalshi auth or order endpoints (answer is no in v1).

## Picks scorecard (claims layer, phase 1; approved by Drew 2026-11-23)

What shows and articles pick for upcoming games, graded after the games (`src/picks.ts`, `scripts/picks.ts`). The point
is to learn which sources, if any, beat the line. **No model reads picks.** Making a source or claim type a model
input is phase 3, needs a few hundred graded examples and a new `model_version`, and needs asking.

- `npm run picks:extract` (Haiku; not on cron): windows that sound like a pick (`PICK_RE`) go to one
  extraction call per transcript; rows land in `picks` (append-only, triggers refuse update and delete). `pick_runs`
  remembers each file by hash, including files with no pick windows. `--dry-run` sizes a job with no API calls.
- Kinds: spread, moneyline, total over/under, team total over/under, lean. Fields: channel, collection, host when
  the text names one (rare: captions do not label speakers), stated line, strength, quote.
- A pick maps to the first game between its two teams that kicks off after the publish time, within 9 days
  (`mapPickToGame`). Mascots fall away in `resolvePickTeam`. Unmatched picks are stored with `game_id` NULL and
  never graded; a recap published after the game cannot match.
- Grades are computed at read time (`gradePick`), never stored. Spread picks grade against the stated line when it
  is within 6 points of the logged Vegas line, else the Vegas line (the last non-manual snapshot's `vegas_spread`
  before kickoff). Totals and team totals need a stated number. Games this project never snapshotted have no Vegas
  line, so a spread pick there grades only with a stated line.
- One episode picking both sides of a game on the same board with no named host is a panel disagreeing; those
  picks are stored and set aside (`conflictedIds`).
- Leaderboard per channel and per collection: against the spread, straight up, underdogs picked, totals, leans.
  `npm run picks:report`, a "Picks scorecard" section in the weekly report, and the Picks tab in Forecast Desk.
  Break-even against the spread is 52.4%.
- First backfill 2026-11-23 over transcripts published since 2026-10-20, stopped at 2,831 of 3,293 files when the API
  balance ran low; Drew chose to leave the rest (348 files with pick windows, `npm run picks:extract` resumes it).
  No picks cron is installed: extraction runs only when started by hand.
- Not built: phase 2 (matchup claims tied to a CFBD stat).

## Transcripts (context, and the input to the injury layer of v2, v4, v4.1 and v5)

`data/transcripts/<collection>/*.md|*.txt` are YouTube transcripts (Texas football shows, pressers, film reviews) pushed from `~/Desktop/Home/TranscriptGPT`. The `.md` ones carry YAML frontmatter (title, channel, url, video_id, saved). They are gitignored with the rest of `data/`. Use them when Drew asks for qualitative context on a game or team (injuries, QB situation, coaching sentiment). They are not a rating source for v1. The only model that reads them is `v2-qb` (see Model v2 above), which Drew approved on 2026-11-02; wiring them into anything else still needs asking.

Availability facts go in `news_facts` (see `src/news.ts`). Two ways to fill it: `npm run news:extract` calls the Claude API (needs a funded `ANTHROPIC_API_KEY` in `.env`), or the no-API path: `npm run news:windows` dumps the availability segments to `data/news-work/*.windows.json`, a Claude Code session writes the matching `*.facts.json` by hand, and `npm run news:import` stores them through the same code path. Player names are resolved to the official CFBD roster on every extract/import (`src/players.ts`; spoken form kept in `player_raw`), so caption misspellings like Kamarion/Kamario Taylor collapse to one name. `npm run news:players -- --dry-run` previews a backfill of already-stored facts; it only renames when the match is unambiguous (last name within one edit, then position, then first name), and leaves the name alone otherwise. Team names the extractor writes differently from CFBD ("Central Florida", "Brigham Young") go in the `news` section of `config/team-aliases.json`; after adding one, `npx tsx scripts/news.ts teams --dry-run` previews giving the already-stored facts their team (and roster names), and the same command without the flag applies it. Only rows with no team are touched. Official conference availability reports are a second source: TranscriptGPT's `availability.js` saves each SEC report (all 16 teams, posted Wed-Fri evenings and ~90 min before kickoff) as slim JSON under `data/availability/sec/`, and `npm run news:availability` turns it into facts at confidence 1.0 with as_of = the report's posting time (`src/availability.ts`; no model, no API cost). It stores every non-available row, and an "Available" row only when it clears a non-available fact from the last 21 days. The fetch is a POST to the vendor API, which is why it lives in TranscriptGPT: this project stays GET-only. TranscriptGPT's `rss.js` also saves injury-relevant articles from the Yahoo college football feed into `data/transcripts/rss news/`, which news:extract handles like any transcript. The scraper now writes `published:` (video publish time) next to `saved:`; `as_of` uses it when present and falls back to `saved`. After backfilling `published:` into older transcripts (`node backfill-published.js` in TranscriptGPT), run `npm run news:restamp` to move already-stored facts to their publish dates so the News check attaches them to the right game.
