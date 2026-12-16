import { initResearch } from '../../cfb-forecast-log/src/research';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { z } from 'zod';
import type { AdjustedSchema, ConferenceSchema, EloSchema, GameLinesSchema, GamePlayersSchema, GameSchema, GameTeamSchema, PlayerSeasonSchema, RankingSchema, RatingHistorySchema, SrsSchema, TeamSchema, TeamSeasonSchema } from './cbbd';
import { DATA_DIR, SCHEMA_PATH } from './paths';

export type Db = Database.Database;

export function openDb(file?: string): Db {
  const dbPath = file ?? process.env.DB_PATH ?? path.join(DATA_DIR, 'cbb.db');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  // Columns added after the table existed (CREATE TABLE IF NOT EXISTS does not add them). Before the schema runs,
  // because its append-only trigger names them.
  const cols = new Set((db.prepare('PRAGMA table_info(forecasts)').all() as { name: string }[]).map((c) => c.name));
  if (cols.size > 0) for (const [name, type] of [['poly_bid', 'REAL'], ['poly_ask', 'REAL'], ['poly_mid', 'REAL'], ['poly_slug', 'TEXT']]) if (!cols.has(name)) db.exec(`ALTER TABLE forecasts ADD COLUMN ${name} ${type}`);
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  initResearch(db);
  return db;
}

type P<S extends z.ZodTypeAny> = z.infer<S>;
const b = (x: boolean | null | undefined) => (x === null || x === undefined ? null : x ? 1 : 0);
const J = JSON.stringify;
const now = () => new Date().toISOString();

/** Rows come as validated fields + the API's raw object (same index). Each store runs in the caller's transaction. */
export function storeConferences(db: Db, rows: P<typeof ConferenceSchema>[]): number {
  const st = db.prepare(`INSERT INTO conferences (conf_id, name, abbreviation, short_name) VALUES (?, ?, ?, ?)
    ON CONFLICT(conf_id) DO UPDATE SET name = excluded.name, abbreviation = excluded.abbreviation, short_name = excluded.short_name`);
  for (const r of rows) st.run(r.id, r.name, r.abbreviation, r.shortName);
  return rows.length;
}

export function storeTeams(db: Db, rows: P<typeof TeamSchema>[], raw: unknown[]): number {
  const st = db.prepare(`INSERT INTO teams (team_id, school, conference, conf_id, abbreviation, display_name, mascot, venue, city, state, raw, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id) DO UPDATE SET school = excluded.school, conference = excluded.conference, conf_id = excluded.conf_id, abbreviation = excluded.abbreviation,
      display_name = excluded.display_name, mascot = excluded.mascot, venue = excluded.venue, city = excluded.city, state = excluded.state, raw = excluded.raw, updated_at = excluded.updated_at`);
  rows.forEach((r, i) => st.run(r.id, r.school, r.conference, r.conferenceId, r.abbreviation, r.displayName, r.mascot, r.currentVenue, r.currentCity, r.currentState, J(raw[i]), now()));
  return rows.length;
}

export function storeGames(db: Db, rows: P<typeof GameSchema>[], raw: unknown[]): number {
  const st = db.prepare(`INSERT INTO games (game_id, season, season_type, start_utc, start_tbd, status, neutral_site, conference_game, game_type, tournament,
      home_team_id, home_team, home_conference, home_points, home_seed, home_elo_start, home_elo_end,
      away_team_id, away_team, away_conference, away_points, away_seed, away_elo_start, away_elo_end, venue, raw, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(game_id) DO UPDATE SET season = excluded.season, season_type = excluded.season_type, start_utc = excluded.start_utc, start_tbd = excluded.start_tbd,
      status = excluded.status, neutral_site = excluded.neutral_site, conference_game = excluded.conference_game, game_type = excluded.game_type, tournament = excluded.tournament,
      home_team_id = excluded.home_team_id, home_team = excluded.home_team, home_conference = excluded.home_conference, home_points = excluded.home_points,
      home_seed = excluded.home_seed, home_elo_start = excluded.home_elo_start, home_elo_end = excluded.home_elo_end,
      away_team_id = excluded.away_team_id, away_team = excluded.away_team, away_conference = excluded.away_conference, away_points = excluded.away_points,
      away_seed = excluded.away_seed, away_elo_start = excluded.away_elo_start, away_elo_end = excluded.away_elo_end, venue = excluded.venue, raw = excluded.raw, updated_at = excluded.updated_at`);
  rows.forEach((g, i) =>
    st.run(g.id, g.season, g.seasonType, g.startDate, b(g.startTimeTbd), g.status, b(g.neutralSite), b(g.conferenceGame), g.gameType, g.tournament,
      g.homeTeamId, g.homeTeam, g.homeConference, g.homePoints, g.homeSeed, g.homeTeamEloStart, g.homeTeamEloEnd,
      g.awayTeamId, g.awayTeam, g.awayConference, g.awayPoints, g.awaySeed, g.awayTeamEloStart, g.awayTeamEloEnd, g.venue, J(raw[i]), now()),
  );
  return rows.length;
}

export function storeGameTeams(db: Db, rows: P<typeof GameTeamSchema>[], raw: unknown[]): number {
  const st = db.prepare(`INSERT OR REPLACE INTO game_team_stats (game_id, team_id, season, team, opponent_id, is_home, pace, possessions, points, off_rating, efg, tov_ratio, orb_pct, ft_rate, raw, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  rows.forEach((r, i) => {
    const s = r.teamStats;
    const f = s.fourFactors;
    st.run(r.gameId, r.teamId, r.season, r.team, r.opponentId, b(r.isHome), r.pace, s.possessions, s.points.total, s.rating, f.effectiveFieldGoalPct, f.turnoverRatio, f.offensiveReboundPct, f.freeThrowRate, J(raw[i]), now());
  });
  return rows.length;
}

export function storeGamePlayers(db: Db, rows: P<typeof GamePlayersSchema>[], raw: unknown[]): number {
  const st = db.prepare(`INSERT OR REPLACE INTO game_player_stats (game_id, team_id, athlete_id, season, name, starter, minutes, points, raw, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let n = 0;
  rows.forEach((r, i) => {
    const rawPlayers = (raw[i] as { players: unknown[] }).players;
    r.players.forEach((p, j) => {
      st.run(r.gameId, r.teamId, p.athleteId, r.season, p.name, b(p.starter), p.minutes ?? null, p.points ?? null, J(rawPlayers[j]), now());
      n += 1;
    });
  });
  return n;
}

export function storeLines(db: Db, rows: P<typeof GameLinesSchema>[]): number {
  const st = db.prepare(`INSERT OR REPLACE INTO lines (game_id, provider, spread, over_under, home_moneyline, away_moneyline, spread_open, over_under_open, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let n = 0;
  for (const g of rows)
    for (const l of g.lines) {
      st.run(g.gameId, l.provider, l.spread, l.overUnder, l.homeMoneyline, l.awayMoneyline, l.spreadOpen, l.overUnderOpen, now());
      n += 1;
    }
  return n;
}

export function storeRatingHistory(db: Db, rows: P<typeof RatingHistorySchema>[], raw: unknown[]): number {
  const st = db.prepare(`INSERT OR REPLACE INTO ratings_daily (season, date, team_id, team, series, games, off_rating, def_rating, net_rating, srs, rank_net, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  rows.forEach((r, i) => st.run(r.season, r.date, r.teamId, r.team, r.series, r.games, r.offensiveRating, r.defensiveRating, r.netRating, r.srs, r.rankings.net, J(raw[i])));
  return rows.length;
}

export function storeSnapshot(db: Db, source: 'adjusted' | 'srs' | 'elo', asOf: string, rows: (P<typeof AdjustedSchema> | P<typeof SrsSchema> | P<typeof EloSchema>)[], raw: unknown[]): number {
  const st = db.prepare(`INSERT OR REPLACE INTO ratings_snapshots (source, season, as_of, team_id, team, value, raw) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  rows.forEach((r, i) => {
    const value = 'netRating' in r ? r.netRating : 'rating' in r ? r.rating : r.elo;
    st.run(source, r.season, asOf, r.teamId, r.team, value, J(raw[i]));
  });
  return rows.length;
}

export function storeTeamSeason(db: Db, seasonType: string, rows: P<typeof TeamSeasonSchema>[], raw: unknown[]): number {
  const st = db.prepare(`INSERT OR REPLACE INTO team_season_stats (season, season_type, team_id, team, games, wins, losses, pace, raw, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  rows.forEach((r, i) => st.run(r.season, seasonType, r.teamId, r.team, r.games, r.wins, r.losses, r.pace, J(raw[i]), now()));
  return rows.length;
}

export function storePlayerSeason(db: Db, seasonType: string, rows: P<typeof PlayerSeasonSchema>[], raw: unknown[]): number {
  const st = db.prepare(`INSERT OR REPLACE INTO player_season_stats (season, season_type, athlete_id, team_id, name, raw, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  rows.forEach((r, i) => st.run(r.season, seasonType, r.athleteId, r.teamId, r.name, J(raw[i]), now()));
  return rows.length;
}

export function storeRankings(db: Db, rows: P<typeof RankingSchema>[]): number {
  const st = db.prepare(`INSERT OR REPLACE INTO rankings (season, season_type, week, poll_type, team_id, team, ranking, points, first_place_votes, poll_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const r of rows) st.run(r.season, r.seasonType, r.week, r.pollType, r.teamId, r.team, r.ranking, r.points, r.firstPlaceVotes, r.pollDate);
  return rows.length;
}

export const isDone = (db: Db, key: string) => !!db.prepare(`SELECT 1 FROM sync_done WHERE key = ?`).get(key);
export const markDone = (db: Db, key: string, rows: number) =>
  db.prepare(`INSERT OR REPLACE INTO sync_done (key, rows, done_at) VALUES (?, ?, ?)`).run(key, rows, now());
