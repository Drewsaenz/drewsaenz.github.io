/** Model inputs read from the stored CBBD data: lines, point-in-time ratings, Division I games. */
import type { Db } from '../db';

/** Book order for the spread used as "Vegas": the first one with a spread. */
export const PROVIDERS = ['Draft Kings', 'Bovada', 'ESPN BET', 'consensus'];

export function spreadFor(db: Db, gameId: number): number | null {
  const rows = db.prepare('SELECT provider, spread FROM lines WHERE game_id = ? AND spread IS NOT NULL').all(gameId) as { provider: string; spread: number }[];
  if (rows.length === 0) return null;
  rows.sort((a, b) => rank(a.provider) - rank(b.provider));
  return rows[0].spread;
}
const rank = (p: string) => (PROVIDERS.indexOf(p) < 0 ? 99 : PROVIDERS.indexOf(p));

/**
 * The rating date a game at `atIso` may use: a CBBD rating dated D includes games tipped before 10:00 UTC on D, so a
 * game (or a snapshot) at time T reads the latest D with D 10:00 UTC <= T. Point-in-time, no leak.
 */
export function ratingDateFor(atIso: string): string {
  const t = new Date(atIso);
  const d = t.toISOString().slice(0, 10);
  return t.getTime() >= Date.parse(`${d}T10:00:00Z`) ? d : new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

export class NetRatings {
  private readonly st;
  constructor(db: Db) {
    this.st = db.prepare('SELECT date, net_rating FROM ratings_daily WHERE season = ? AND team_id = ? AND date <= ? AND net_rating IS NOT NULL ORDER BY date DESC LIMIT 1');
  }
  /** Latest net rating usable at `atIso`, with its date; null if none within `maxAgeDays`. */
  get(season: number, teamId: number, atIso: string, maxAgeDays = 3): { net: number; date: string } | null {
    const d = ratingDateFor(atIso);
    const r = this.st.get(season, teamId, d) as { date: string; net_rating: number } | undefined;
    if (!r || Date.parse(d) - Date.parse(r.date) > maxAgeDays * 86_400_000) return null;
    return { net: r.net_rating, date: r.date };
  }
}

export interface GameRow {
  game_id: number;
  season: number;
  start_utc: string;
  status: string;
  neutral_site: number;
  home_team_id: number;
  home_team: string;
  away_team_id: number;
  away_team: string;
  home_points: number | null;
  away_points: number | null;
  home_elo_start: number | null;
  away_elo_start: number | null;
}

/** Final games between two Division I teams (both in `teams`) in the given seasons. */
export function d1Finals(db: Db, from: number, to: number): GameRow[] {
  return db
    .prepare(
      `SELECT game_id, season, start_utc, status, neutral_site, home_team_id, home_team, away_team_id, away_team, home_points, away_points, home_elo_start, away_elo_start
       FROM games WHERE season BETWEEN ? AND ? AND status = 'final' AND home_points IS NOT NULL AND away_points IS NOT NULL AND home_points <> away_points
         AND home_team_id IN (SELECT team_id FROM teams) AND away_team_id IN (SELECT team_id FROM teams)
       ORDER BY start_utc`,
    )
    .all(from, to) as GameRow[];
}
