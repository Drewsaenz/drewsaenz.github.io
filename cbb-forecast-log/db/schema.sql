-- cbb-forecast-log schema. Every table keeps the API row as JSON in `raw`, so "all the stats" are stored
-- even where only the columns a model needs are broken out. Upserts replace a row with the API's latest.
-- Phase 2 (forecasts, markets) will add append-only tables like cfb-forecast-log's.

CREATE TABLE IF NOT EXISTS conferences (
  conf_id      INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  abbreviation TEXT,
  short_name   TEXT
);

CREATE TABLE IF NOT EXISTS teams (
  team_id      INTEGER PRIMARY KEY,     -- CBBD id
  school       TEXT NOT NULL,
  conference   TEXT,
  conf_id      INTEGER,
  abbreviation TEXT,
  display_name TEXT,
  mascot       TEXT,
  venue        TEXT,
  city         TEXT,
  state        TEXT,
  raw          TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS games (
  game_id          INTEGER PRIMARY KEY,  -- CBBD id
  season           INTEGER NOT NULL,
  season_type      TEXT NOT NULL,        -- regular | postseason | preseason
  start_utc        TEXT NOT NULL,
  start_tbd        INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL,        -- scheduled | in_progress | final | postponed | cancelled
  neutral_site     INTEGER NOT NULL DEFAULT 0,
  conference_game  INTEGER NOT NULL DEFAULT 0,
  game_type        TEXT,
  tournament       TEXT,
  home_team_id     INTEGER NOT NULL,
  home_team        TEXT NOT NULL,
  home_conference  TEXT,
  home_points      INTEGER,
  home_seed        INTEGER,
  home_elo_start   REAL,                 -- pre-game Elo: leak-free for every past season
  home_elo_end     REAL,
  away_team_id     INTEGER NOT NULL,
  away_team        TEXT NOT NULL,
  away_conference  TEXT,
  away_points      INTEGER,
  away_seed        INTEGER,
  away_elo_start   REAL,
  away_elo_end     REAL,
  venue            TEXT,
  raw              TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_games_season ON games(season, start_utc);

-- Team box score per game (both sides; four factors broken out, everything else in raw).
CREATE TABLE IF NOT EXISTS game_team_stats (
  game_id      INTEGER NOT NULL,
  team_id      INTEGER NOT NULL,
  season       INTEGER NOT NULL,
  team         TEXT NOT NULL,
  opponent_id  INTEGER NOT NULL,
  is_home      INTEGER NOT NULL,
  pace         REAL,
  possessions  REAL,
  points       INTEGER,
  off_rating   REAL,                     -- points per 100 possessions
  efg          REAL,
  tov_ratio    REAL,
  orb_pct      REAL,
  ft_rate      REAL,
  raw          TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (game_id, team_id)
);

-- Player box score per game (optional: `backfill -- --players`, daily sync includes it).
CREATE TABLE IF NOT EXISTS game_player_stats (
  game_id      INTEGER NOT NULL,
  team_id      INTEGER NOT NULL,
  athlete_id   INTEGER NOT NULL,
  season       INTEGER NOT NULL,
  name         TEXT NOT NULL,
  starter      INTEGER,
  minutes      REAL,
  points       INTEGER,
  raw          TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (game_id, team_id, athlete_id)
);

-- Betting lines by provider (home perspective: negative spread = home favored).
CREATE TABLE IF NOT EXISTS lines (
  game_id          INTEGER NOT NULL,
  provider         TEXT NOT NULL,
  spread           REAL,
  over_under       REAL,
  home_moneyline   INTEGER,
  away_moneyline   INTEGER,
  spread_open      REAL,
  over_under_open  REAL,
  fetched_at       TEXT NOT NULL,
  PRIMARY KEY (game_id, provider)
);

-- Daily point-in-time ratings from /ratings/history (adjusted efficiency + SRS). Leak-free model input.
CREATE TABLE IF NOT EXISTS ratings_daily (
  season       INTEGER NOT NULL,
  date         TEXT NOT NULL,            -- UTC rating date; includes games tipped before 10:00 UTC that day
  team_id      INTEGER NOT NULL,
  team         TEXT NOT NULL,
  series       TEXT NOT NULL,            -- published (captured that day) | replay (rebuilt later)
  games        INTEGER,
  off_rating   REAL,
  def_rating   REAL,
  net_rating   REAL,
  srs          REAL,
  rank_net     INTEGER,
  raw          TEXT NOT NULL,
  PRIMARY KEY (season, date, team_id)
);

-- Our own daily snapshot of the "current" rating endpoints (adjusted, srs, elo): what they said on as_of.
CREATE TABLE IF NOT EXISTS ratings_snapshots (
  source       TEXT NOT NULL,            -- adjusted | srs | elo
  season       INTEGER NOT NULL,
  as_of        TEXT NOT NULL,            -- YYYY-MM-DD (America/Chicago) of the pull
  team_id      INTEGER NOT NULL,
  team         TEXT NOT NULL,
  value        REAL,                     -- net rating, srs or elo
  raw          TEXT NOT NULL,
  PRIMARY KEY (source, season, as_of, team_id)
);

CREATE TABLE IF NOT EXISTS team_season_stats (
  season       INTEGER NOT NULL,
  season_type  TEXT NOT NULL,
  team_id      INTEGER NOT NULL,
  team         TEXT NOT NULL,
  games        INTEGER,
  wins         INTEGER,
  losses       INTEGER,
  pace         REAL,
  raw          TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (season, season_type, team_id)
);

CREATE TABLE IF NOT EXISTS player_season_stats (
  season       INTEGER NOT NULL,
  season_type  TEXT NOT NULL,
  athlete_id   INTEGER NOT NULL,
  team_id      INTEGER NOT NULL,
  name         TEXT NOT NULL,
  raw          TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (season, season_type, athlete_id, team_id)
);

CREATE TABLE IF NOT EXISTS rankings (
  season       INTEGER NOT NULL,
  season_type  TEXT NOT NULL,
  week         INTEGER NOT NULL,
  poll_type    TEXT NOT NULL,
  team_id      INTEGER NOT NULL,
  team         TEXT NOT NULL,
  ranking      INTEGER,
  points       INTEGER,
  first_place_votes INTEGER,
  poll_date    TEXT,
  PRIMARY KEY (season, season_type, week, poll_type, team_id)
);

-- Resumable backfill: a window recorded here is not fetched again.
CREATE TABLE IF NOT EXISTS sync_done (
  key          TEXT PRIMARY KEY,         -- e.g. games:2025-11-03..2025-11-05
  rows         INTEGER NOT NULL,
  done_at      TEXT NOT NULL
);

-- ---- Phase 2: forecasts (append-only, as in cfb-forecast-log) ----

CREATE TABLE IF NOT EXISTS markets (
  ticker      TEXT PRIMARY KEY,
  game_id     INTEGER NOT NULL REFERENCES games(game_id),
  yes_team    TEXT NOT NULL,          -- CBBD school that pays $1 on YES
  close_utc   TEXT
);

CREATE TABLE IF NOT EXISTS forecasts (
  id              INTEGER PRIMARY KEY,
  game_id         INTEGER NOT NULL REFERENCES games(game_id),
  ticker          TEXT REFERENCES markets(ticker),
  snapshot_kind   TEXT NOT NULL,      -- 'morning' | 'pregame' | 'manual'
  snapshot_utc    TEXT NOT NULL,
  model_version   TEXT NOT NULL,
  my_prob         REAL NOT NULL,      -- P(yes_team wins)
  yes_bid         INTEGER,            -- cents
  yes_ask         INTEGER,            -- cents
  market_mid      REAL,               -- (bid+ask)/200
  vegas_spread    REAL,               -- home-perspective spread at the snapshot (negative = home favored)
  vegas_prob      REAL,               -- spread -> P(yes_team wins)
  outcome         INTEGER,            -- 1 yes_team won, 0 lost, NULL pending
  resolved_at     TEXT,
  poly_bid        REAL,               -- Polymarket best bid for yes_team, cents (2026-12-12; NULL before, or no matching market)
  poly_ask        REAL,               -- cents
  poly_mid        REAL,               -- (bid+ask)/200 when both sides are quoted within 10 cents, else NULL
  poly_slug       TEXT                -- Polymarket event slug
);
CREATE INDEX IF NOT EXISTS idx_forecasts_game ON forecasts(game_id, snapshot_kind);
CREATE UNIQUE INDEX IF NOT EXISTS ux_forecasts_snapshot
  ON forecasts(game_id, ticker, snapshot_kind, model_version)
  WHERE snapshot_kind <> 'manual';
CREATE TRIGGER IF NOT EXISTS trg_forecasts_no_delete
  BEFORE DELETE ON forecasts
BEGIN
  SELECT RAISE(ABORT, 'forecasts is append-only: deletes are not allowed');
END;
DROP TRIGGER IF EXISTS trg_forecasts_resolve_only;
CREATE TRIGGER IF NOT EXISTS trg_forecasts_resolve_only2
  BEFORE UPDATE ON forecasts
  WHEN OLD.outcome IS NOT NULL
    OR NEW.game_id       IS NOT OLD.game_id
    OR NEW.ticker        IS NOT OLD.ticker
    OR NEW.snapshot_kind IS NOT OLD.snapshot_kind
    OR NEW.snapshot_utc  IS NOT OLD.snapshot_utc
    OR NEW.model_version IS NOT OLD.model_version
    OR NEW.my_prob       IS NOT OLD.my_prob
    OR NEW.yes_bid       IS NOT OLD.yes_bid
    OR NEW.yes_ask       IS NOT OLD.yes_ask
    OR NEW.market_mid    IS NOT OLD.market_mid
    OR NEW.vegas_spread  IS NOT OLD.vegas_spread
    OR NEW.vegas_prob    IS NOT OLD.vegas_prob
    OR NEW.poly_bid      IS NOT OLD.poly_bid
    OR NEW.poly_ask      IS NOT OLD.poly_ask
    OR NEW.poly_mid      IS NOT OLD.poly_mid
    OR NEW.poly_slug     IS NOT OLD.poly_slug
BEGIN
  SELECT RAISE(ABORT, 'forecasts is append-only: only outcome/resolved_at may be filled, once');
END;

-- Rows that cannot be graded fairly (game cancelled or moved after the snapshot). Kept apart so forecasts stays append-only.
CREATE TABLE IF NOT EXISTS forecast_voids (
  forecast_id INTEGER PRIMARY KEY REFERENCES forecasts(id),
  reason      TEXT NOT NULL,
  voided_at   TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS trg_voids_no_delete BEFORE DELETE ON forecast_voids
BEGIN
  SELECT RAISE(ABORT, 'forecast_voids is append-only');
END;
CREATE TRIGGER IF NOT EXISTS trg_voids_no_update BEFORE UPDATE ON forecast_voids
BEGIN
  SELECT RAISE(ABORT, 'forecast_voids is append-only');
END;

-- ---- News: availability facts extracted from transcripts and articles (TranscriptGPT -> data/transcripts/) ----
CREATE TABLE IF NOT EXISTS news_facts (
  id            INTEGER PRIMARY KEY,
  source_url    TEXT NOT NULL,
  source_channel TEXT,
  source_title  TEXT,
  as_of         TEXT NOT NULL,        -- publish time if the scraper recorded one, else the scrape time
  team_raw      TEXT NOT NULL,
  team          TEXT,                 -- CBBD school when resolvable
  team_id       INTEGER,
  player        TEXT,                 -- CBBD player name when it resolves, else as extracted
  player_raw    TEXT,
  athlete_id    INTEGER,              -- CBBD athleteId when the name resolves
  position      TEXT,                 -- G | F | C | coach | unknown
  status        TEXT NOT NULL,        -- out | doubtful | questionable | probable | available | returning | limited | unknown
  scope         TEXT,                 -- game | weeks | season | unknown
  game_ref      TEXT,                 -- upcoming | previous | season | unknown
  detail        TEXT,
  confidence    REAL,
  timestamp_sec INTEGER,
  extracted_at  TEXT NOT NULL,
  model         TEXT NOT NULL,
  UNIQUE (source_url, team_raw, player, status)
);
CREATE INDEX IF NOT EXISTS idx_news_facts_team ON news_facts(team_id, as_of);
CREATE TABLE IF NOT EXISTS news_runs (
  source_url    TEXT PRIMARY KEY,
  file          TEXT NOT NULL,
  sha1          TEXT NOT NULL,
  windows       INTEGER NOT NULL,
  facts         INTEGER NOT NULL,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  processed_at  TEXT NOT NULL,
  model         TEXT NOT NULL
);
