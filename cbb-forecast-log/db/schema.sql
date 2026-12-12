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
