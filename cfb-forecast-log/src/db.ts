import { initResearch } from './research';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DATA_DIR, SCHEMA_PATH } from './paths';
import type { GameRow, MarketRow } from './types';

export type Db = Database.Database;

export function openDb(file?: string): Db {
  const dbPath = file ?? process.env.DB_PATH ?? path.join(DATA_DIR, 'forecasts.db');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // Polymarket columns (2026-12-12) are added before the schema runs, because its append-only trigger names them.
  const fcCols = new Set((db.prepare('PRAGMA table_info(forecasts)').all() as { name: string }[]).map((c) => c.name));
  if (fcCols.size > 0) for (const [name, type] of [['poly_bid', 'REAL'], ['poly_ask', 'REAL'], ['poly_mid', 'REAL'], ['poly_slug', 'TEXT']]) if (!fcCols.has(name)) db.exec(`ALTER TABLE forecasts ADD COLUMN ${name} ${type}`);
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  // Columns added after the table existed: CREATE TABLE IF NOT EXISTS does not add them.
  const factCols = new Set((db.prepare('PRAGMA table_info(news_facts)').all() as { name: string }[]).map((c) => c.name));
  if (!factCols.has('player_raw')) db.exec('ALTER TABLE news_facts ADD COLUMN player_raw TEXT');
  if (!factCols.has('game_ref')) db.exec('ALTER TABLE news_facts ADD COLUMN game_ref TEXT');
  if (!factCols.has('role')) db.exec('ALTER TABLE news_facts ADD COLUMN role TEXT');
  initResearch(db);
  return db;
}

/**
 * CFBD can swap home and away on a game after rows are logged (2026-12-03: the neutral-site Big Ten title
 * game went from UCLA-home to Indiana-home). Spreads and margins are stored home-perspective, so a stored
 * game keeps the orientation it was first written with: an incoming swap is turned back, points included.
 */
export function keepOrientation(db: Db, games: GameRow[]): GameRow[] {
  const get = db.prepare(`SELECT home_team, away_team FROM games WHERE game_id = ?`);
  return games.map((g) => {
    const old = get.get(g.game_id) as { home_team: string; away_team: string } | undefined;
    if (!old || old.home_team !== g.away_team || old.away_team !== g.home_team) return g;
    return { ...g, home_team: g.away_team, away_team: g.home_team, home_points: g.away_points, away_points: g.home_points };
  });
}

export function upsertGames(db: Db, games: GameRow[]): void {
  const stmt = db.prepare(`
    INSERT INTO games (game_id, season, week, kickoff_utc, home_team, away_team, neutral_site, home_points, away_points, completed)
    VALUES (@game_id, @season, @week, @kickoff_utc, @home_team, @away_team, @neutral_site, @home_points, @away_points, @completed)
    ON CONFLICT(game_id) DO UPDATE SET
      season = excluded.season, week = excluded.week, kickoff_utc = excluded.kickoff_utc,
      home_team = excluded.home_team, away_team = excluded.away_team, neutral_site = excluded.neutral_site,
      home_points = excluded.home_points, away_points = excluded.away_points, completed = excluded.completed`);
  for (const g of keepOrientation(db, games)) stmt.run(g);
}

export function upsertMarkets(db: Db, markets: MarketRow[]): void {
  const stmt = db.prepare(`
    INSERT INTO markets (ticker, game_id, yes_team, close_utc) VALUES (@ticker, @game_id, @yes_team, @close_utc)
    ON CONFLICT(ticker) DO UPDATE SET game_id = excluded.game_id, yes_team = excluded.yes_team, close_utc = excluded.close_utc`);
  for (const m of markets) stmt.run(m);
}

export interface RatingRow {
  season: number;
  week: number;
  source: string;
  team: string;
  rating: number;
  extra: string | null;
  fetched_at: string;
}

export function upsertRatings(db: Db, rows: RatingRow[]): void {
  const stmt = db.prepare(`
    INSERT INTO ratings (season, week, source, team, rating, extra, fetched_at)
    VALUES (@season, @week, @source, @team, @rating, @extra, @fetched_at)
    ON CONFLICT(season, week, source, team) DO UPDATE SET
      rating = excluded.rating, extra = excluded.extra, fetched_at = excluded.fetched_at`);
  for (const r of rows) stmt.run(r);
}

/** Ratings for a (season, week) grouped by source -> team -> rating. */
export function loadRatings(db: Db, season: number, week: number): Map<string, Map<string, number>> {
  const rows = db
    .prepare('SELECT source, team, rating FROM ratings WHERE season = ? AND week = ?')
    .all(season, week) as { source: string; team: string; rating: number }[];
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!out.has(r.source)) out.set(r.source, new Map());
    out.get(r.source)!.set(r.team, r.rating);
  }
  return out;
}

/** When the least recently pulled source of a ratings week was last pulled; null when the week has no ratings. */
export function ratingsFetchedAt(db: Db, season: number, week: number): string | null {
  const row = db
    .prepare('SELECT MIN(at) AS at FROM (SELECT MAX(fetched_at) AS at FROM ratings WHERE season = ? AND week = ? GROUP BY source)')
    .get(season, week) as { at: string | null };
  return row.at;
}

/** Games that already have a forecast row of this snapshot kind, whatever the model or ticker. */
export function gamesWithKind(db: Db, kind: string): Set<number> {
  return new Set(db.prepare('SELECT DISTINCT game_id FROM forecasts WHERE snapshot_kind = ?').pluck().all(kind) as number[]);
}

/** Sources whose new ratings equal the earlier set for every team both have (at least 50 teams compared). */
export function unchangedSources(prev: Map<string, Map<string, number>>, rows: { source: string; team: string; rating: number }[]): string[] {
  const seen = new Map<string, { n: number; same: number }>();
  for (const r of rows) {
    const before = prev.get(r.source)?.get(r.team);
    if (before === undefined) continue;
    const c = seen.get(r.source) ?? { n: 0, same: 0 };
    c.n += 1;
    if (before === r.rating) c.same += 1;
    seen.set(r.source, c);
  }
  return [...seen].filter(([, c]) => c.n >= 50 && c.same === c.n).map(([s]) => s);
}

export function gamesForSeason(db: Db, season: number): GameRow[] {
  return db.prepare('SELECT * FROM games WHERE season = ? ORDER BY kickoff_utc').all(season) as GameRow[];
}

/** Set of CFBD canonical team names that appear in a season's schedule. */
export function teamsInSeason(db: Db, season: number): Set<string> {
  const rows = db
    .prepare('SELECT home_team AS t FROM games WHERE season = ? UNION SELECT away_team FROM games WHERE season = ?')
    .all(season, season) as { t: string }[];
  return new Set(rows.map((r) => r.t));
}
