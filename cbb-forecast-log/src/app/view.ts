/**
 * Read-only views of data/cbb.db for the Basketball screen of Forecast Desk.
 *
 * Forecast Desk (cfb-forecast-log/src/app/server.ts) serves this at /cbb: it opens cbb.db read-only with its own
 * SQLite driver (better-sqlite3, read-only) and passes the handle in. No writes, no actions. The availability lists
 * reuse src/model/avail.ts, the same code the snapshot runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db';
import { loadAvail, teamAvail } from '../model/avail';

export interface ReadDb {
  prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
}
type Row = Record<string, any>;

const TZ = 'America/Chicago';
const MAIN = 'v2-anchor';
const RAW = 'v1-blend';
const AVAIL = 'v3-avail';
const AVAIL_ANCHOR = 'v4-anchor-avail';

export const cbbPage = (): string => fs.readFileSync(path.join(__dirname, 'page.html'), 'utf8');

const centralDate = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso));
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const brier = (p: number, y: number) => (p - y) ** 2;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Games on one Central date that have forecast rows, home perspective, latest scheduled snapshot (pregame over morning). */
export function board(db: ReadDb, date?: string, now = new Date()): Row {
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : centralDate(now.toISOString());
  const games = (db
    .prepare(`SELECT g.game_id, g.start_utc, g.status, g.neutral_site, g.home_team, g.away_team, g.home_team_id, g.away_team_id, g.home_points, g.away_points
      FROM games g WHERE g.start_utc >= ? AND g.start_utc < ? AND g.game_id IN (SELECT game_id FROM forecasts) ORDER BY g.start_utc, g.home_team`)
    .all(`${addDays(day, -1)}T00:00:00Z`, `${addDays(day, 2)}T00:00:00Z`) as Row[]).filter((g) => centralDate(g.start_utc) === day);
  const rowsFor = db.prepare(`SELECT f.snapshot_kind kind, f.snapshot_utc at, f.model_version model, f.my_prob p, f.market_mid k, f.poly_mid pm, f.vegas_prob v, f.vegas_spread spread, f.outcome y,
      (SELECT 1 FROM forecast_voids x WHERE x.forecast_id = f.id) voided
    FROM forecasts f JOIN markets m ON m.ticker = f.ticker WHERE f.game_id = ? AND m.yes_team = ? ORDER BY f.snapshot_utc`);
  const since = new Date(Date.parse(`${day}T12:00:00Z`) - 5 * 86_400_000).toISOString();
  const flags = db.prepare(`SELECT status, COUNT(DISTINCT player) n FROM news_facts WHERE team_id = ? AND as_of >= ? AND as_of <= ? AND player IS NOT NULL AND position <> 'coach'
      AND COALESCE(game_ref, 'unknown') <> 'previous' AND status IN ('out', 'doubtful', 'questionable') GROUP BY status`);

  const out = games.map((g) => {
    const rows = rowsFor.all(g.game_id, g.home_team) as Row[];
    const current = rows.filter((r) => !r.voided && r.kind !== 'manual').pop() ?? rows.filter((r) => !r.voided).pop() ?? rows.at(-1);
    const kind = current?.kind ?? null;
    const latest = (model: string) => rows.filter((r) => r.kind === kind && r.at === current?.at && r.model === model).pop() ?? null;
    const m = latest(MAIN);
    const r = latest(RAW);
    const a3 = latest(AVAIL);
    const a4 = latest(AVAIL_ANCHOR);
    const flag = (id: number) => Object.fromEntries((flags.all(id, since, `${addDays(day, 1)}T12:00:00Z`) as Row[]).map((x) => [x.status, x.n]));
    return {
      id: g.game_id, start: g.start_utc, status: g.status, neutral: !!g.neutral_site, home: g.home_team, away: g.away_team,
      home_points: g.home_points, away_points: g.away_points, kind, at: m?.at ?? r?.at ?? null, voided: !!(m?.voided ?? r?.voided),
      model: m?.p ?? null, ratings: r?.p ?? null, news_model: a4?.p ?? null, news_ratings: a3?.p ?? null, kalshi: (m ?? r)?.k ?? null, poly: (m ?? r)?.pm ?? null, vegas: (m ?? r)?.v ?? null, spread: (m ?? r)?.spread ?? null,
      home_news: flag(g.home_team_id), away_news: flag(g.away_team_id),
    };
  });
  const dates = (db.prepare(`SELECT DISTINCT substr(g.start_utc, 1, 10) d FROM games g WHERE g.game_id IN (SELECT game_id FROM forecasts) ORDER BY d`).all() as Row[]).map((x) => x.d);
  return { date: day, today: centralDate(now.toISOString()), first: dates[0] ?? null, last: dates[dates.length - 1] ?? null, main_model: MAIN, ratings_model: RAW, news_model: AVAIL_ANCHOR, news_ratings_model: AVAIL, games: out };
}

function players(db: ReadDb, season: number, teamId: number): Row[] {
  return (db.prepare(`SELECT name, raw FROM player_season_stats WHERE season = ? AND team_id = ? AND season_type = 'regular'`).all(season, teamId) as Row[])
    .map((p) => {
      const r = JSON.parse(p.raw);
      const g = r.games || 0;
      return { name: p.name, pos: r.position ?? '', games: g, starts: r.starts ?? null, mpg: g ? r.minutes / g : null, ppg: g ? r.points / g : null, usage: r.usage ?? null, porpag: r.PORPAG ?? null };
    })
    .filter((p) => p.games > 0)
    .sort((a, b) => (b.mpg ?? 0) - (a.mpg ?? 0));
}

function rating(db: ReadDb, season: number, teamId: number): Row | null {
  return (db.prepare(`SELECT date, games, off_rating, def_rating, net_rating, srs, rank_net FROM ratings_daily WHERE season = ? AND team_id = ? ORDER BY date DESC LIMIT 1`).get(season, teamId) as Row) ?? null;
}

function facts(db: ReadDb, teamId: number, sinceIso: string, limit = 40): Row[] {
  return db
    .prepare(`SELECT as_of, player, position, status, scope, COALESCE(game_ref, 'unknown') game_ref, detail, confidence, source_channel, source_title, source_url
      FROM news_facts WHERE team_id = ? AND as_of >= ? ORDER BY as_of DESC LIMIT ?`)
    .all(teamId, sinceIso, limit) as Row[];
}

function schedule(db: ReadDb, season: number, teamId: number): Row[] {
  return (db
    .prepare(`SELECT game_id, start_utc, status, neutral_site, home_team_id, home_team, away_team, home_points, away_points FROM games
      WHERE season = ? AND (home_team_id = ? OR away_team_id = ?) AND status NOT IN ('cancelled', 'postponed') ORDER BY start_utc`)
    .all(season, teamId, teamId) as Row[]).map((g) => {
    const home = g.home_team_id === teamId;
    const us = home ? g.home_points : g.away_points;
    const them = home ? g.away_points : g.home_points;
    return { id: g.game_id, start: g.start_utc, opponent: home ? g.away_team : g.home_team, site: g.neutral_site ? 'N' : home ? 'H' : 'A', final: g.status === 'final', us, them, won: g.status === 'final' ? us > them : null };
  });
}

export function game(db: ReadDb, id: number): Row | null {
  const g = db.prepare(`SELECT game_id, season, start_utc, status, neutral_site, tournament, home_team, away_team, home_team_id, away_team_id, home_points, away_points, home_elo_start, away_elo_start FROM games WHERE game_id = ?`).get(id) as Row | undefined;
  if (!g) return null;
  const snaps = db
    .prepare(`SELECT f.snapshot_kind kind, f.snapshot_utc at, f.model_version model, f.my_prob p, f.yes_bid bid, f.yes_ask ask, f.market_mid k, f.poly_bid pbid, f.poly_ask pask, f.poly_mid pm, f.poly_slug pslug, f.vegas_prob v, f.vegas_spread spread, f.outcome y,
        (SELECT reason FROM forecast_voids x WHERE x.forecast_id = f.id) void_reason
      FROM forecasts f JOIN markets m ON m.ticker = f.ticker WHERE f.game_id = ? AND m.yes_team = ? ORDER BY f.snapshot_utc, f.model_version`)
    .all(id, g.home_team) as Row[];
  const lines = db.prepare(`SELECT provider, spread, over_under, home_moneyline, away_moneyline, spread_open FROM lines WHERE game_id = ? ORDER BY provider`).all(id) as Row[];
  const since = new Date(Date.parse(g.start_utc) - 10 * 86_400_000).toISOString();
  // What v3/v4 counted: as of the game's last scheduled snapshot, or now if none was logged yet (and the game has not tipped).
  const lastSnap = (db.prepare(`SELECT MAX(snapshot_utc) at FROM forecasts WHERE game_id = ? AND snapshot_kind <> 'manual'`).get(id) as Row).at as string | null;
  const availAt = lastSnap ?? (Date.parse(g.start_utc) > Date.now() ? new Date().toISOString() : null);
  const cfg = availAt ? loadAvail() : null;
  const availFor = (teamId: number) => {
    if (!cfg || !availAt) return null;
    const a = teamAvail(db as unknown as Db, cfg, g.season, teamId, availAt);
    return { at: availAt, logged: !!lastSnap, regulars: a.regulars, lost_points: Math.min(cfg.team_cap, cfg.beta_v3 * a.lost), items: a.items };
  };
  const side = (teamId: number, team: string, elo: number | null) => ({
    team, team_id: teamId, elo, rating: rating(db, g.season, teamId), players: players(db, g.season, teamId).slice(0, 9),
    news: facts(db, teamId, since), avail: availFor(teamId), last: schedule(db, g.season, teamId).filter((x) => x.final && x.start < g.start_utc).slice(-5),
  });
  return {
    id: g.game_id, start: g.start_utc, status: g.status, neutral: !!g.neutral_site, tournament: g.tournament, home_points: g.home_points, away_points: g.away_points,
    home: side(g.home_team_id, g.home_team, g.home_elo_start), away: side(g.away_team_id, g.away_team, g.away_elo_start), snapshots: snaps, lines,
  };
}

export function news(db: ReadDb, days = 3, now = new Date()): Row {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = db
    .prepare(`SELECT COALESCE(team, team_raw) team, team_id, as_of, player, position, status, scope, COALESCE(game_ref, 'unknown') game_ref, detail, confidence, source_channel, source_title, source_url
      FROM news_facts WHERE as_of >= ? ORDER BY as_of DESC`)
    .all(since) as Row[];
  const byTeam = new Map<string, Row>();
  for (const r of rows) {
    const t = byTeam.get(r.team) ?? { team: r.team, team_id: r.team_id, facts: [] };
    t.facts.push(r);
    byTeam.set(r.team, t);
  }
  const sources = db.prepare(`SELECT source_channel channel, COUNT(*) facts, COUNT(DISTINCT source_url) items, MAX(as_of) latest FROM news_facts WHERE as_of >= ? GROUP BY 1 ORDER BY facts DESC`).all(since);
  return { days, teams: [...byTeam.values()].sort((a, b) => a.team.localeCompare(b.team)), sources };
}

export function results(db: ReadDb): Row {
  const rows = db
    .prepare(`SELECT f.snapshot_kind kind, f.model_version model, f.game_id, f.my_prob p, f.market_mid k, f.poly_mid pm, f.vegas_prob v, f.outcome y, g.start_utc, g.home_team, g.away_team, g.home_points, g.away_points, m.yes_team
      FROM forecasts f JOIN games g ON g.game_id = f.game_id JOIN markets m ON m.ticker = f.ticker
      WHERE f.outcome IS NOT NULL AND f.snapshot_kind <> 'manual' AND f.id NOT IN (SELECT forecast_id FROM forecast_voids)
        AND f.ticker = (SELECT MIN(x.ticker) FROM forecasts x WHERE x.game_id = f.game_id AND x.snapshot_kind=f.snapshot_kind AND x.model_version=f.model_version AND x.outcome IS NOT NULL AND x.id NOT IN (SELECT forecast_id FROM forecast_voids))`)
    .all() as Row[];
  const score = (rs: Row[]) => {
    const k = rs.filter((r) => r.k !== null);
    const v = rs.filter((r) => r.v !== null);
    const pm = rs.filter((r) => r.pm !== null);
    return { n_poly: pm.length, pb: avg(pm.map((r) => brier(r.pm, r.y))), n: rs.length, mb: avg(rs.map((r) => brier(r.p, r.y))), kb: avg(k.map((r) => brier(r.k, r.y))), n_vegas: v.length, vb: avg(v.map((r) => brier(r.v, r.y))), mb_lined: avg(v.map((r) => brier(r.p, r.y))) };
  };
  const group = (key: (r: Row) => string) => {
    const m = new Map<string, Row[]>();
    for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  };
  const overall = group((r) => `${r.kind}|${r.model}`).map(([k, rs]) => ({ kind: k.split('|')[0], model: k.split('|')[1], ...score(rs) }));
  const byDay = group((r) => `${centralDate(r.start_utc)}|${r.kind}|${r.model}`).map(([k, rs]) => ({ date: k.split('|')[0], kind: k.split('|')[1], model: k.split('|')[2], ...score(rs) })).filter((d) => d.model === MAIN).reverse();
  // Calibration of the main model, both sides of each game folded in (a 30% call on one side is a 70% call on the other).
  const main = rows.filter((r) => r.model === MAIN && r.kind === 'morning');
  const bins = Array.from({ length: 5 }, (_, i) => ({ lo: 0.5 + i * 0.1, n: 0, sum: 0, won: 0 }));
  for (const r of main) {
    const p = r.p >= 0.5 ? r.p : 1 - r.p;
    const y = r.p >= 0.5 ? r.y : 1 - r.y;
    const b = bins[Math.min(4, Math.floor((p - 0.5) * 10))];
    b.n += 1;
    b.sum += p;
    b.won += y;
  }
  const pending = (db.prepare(`SELECT COUNT(DISTINCT game_id) n FROM forecasts WHERE outcome IS NULL AND snapshot_kind <> 'manual' AND id NOT IN (SELECT forecast_id FROM forecast_voids)`).get() as Row).n;
  return { main_model: MAIN, overall, by_day: byDay.slice(0, 60), calibration: bins.map((b) => ({ range: `${Math.round(b.lo * 100)}-${Math.round(b.lo * 100 + 10)}%`, n: b.n, predicted: b.n ? b.sum / b.n : null, won: b.n ? b.won / b.n : null })), pending_games: pending };
}

/**
 * A team's conference this season, read from its latest game. CBBD's /teams list still files schools under conferences they
 * have left (Texas and Oklahoma in the Big 12, UCLA and USC in the Pac-12, Houston in the American); game rows carry the current one.
 */
const CONF = `COALESCE((SELECT CASE WHEN c.home_team_id = t.team_id THEN c.home_conference ELSE c.away_conference END FROM games c WHERE c.season = ? AND (c.home_team_id = t.team_id OR c.away_team_id = t.team_id) ORDER BY c.start_utc DESC LIMIT 1), t.conference) conference`;

export function teams(db: ReadDb, now = new Date()): Row {
  const season = (db.prepare(`SELECT MAX(season) s FROM ratings_daily`).get() as Row).s as number;
  const date = (db.prepare(`SELECT MAX(date) d FROM ratings_daily WHERE season = ?`).get(season) as Row).d;
  const rows = db
    .prepare(`SELECT t.team_id id, t.school, ${CONF}, r.net_rating net, r.off_rating off, r.def_rating def, r.rank_net rank,
        (SELECT COUNT(*) FROM games g WHERE g.season = ? AND g.status = 'final' AND ((g.home_team_id = t.team_id AND g.home_points > g.away_points) OR (g.away_team_id = t.team_id AND g.away_points > g.home_points))) w,
        (SELECT COUNT(*) FROM games g WHERE g.season = ? AND g.status = 'final' AND ((g.home_team_id = t.team_id AND g.home_points < g.away_points) OR (g.away_team_id = t.team_id AND g.away_points < g.home_points))) l,
        (SELECT COUNT(DISTINCT player) FROM news_facts n WHERE n.team_id = t.team_id AND n.as_of >= ? AND n.status IN ('out', 'doubtful') AND COALESCE(n.game_ref, '') <> 'previous' AND n.position <> 'coach') out_now
      FROM teams t JOIN ratings_daily r ON r.team_id = t.team_id AND r.season = ? AND r.date = ? ORDER BY r.net_rating DESC`)
    .all(season, season, season, new Date(now.getTime() - 5 * 86_400_000).toISOString(), season, date) as Row[];
  return { season, ratings_date: date, teams: rows };
}

export function team(db: ReadDb, id: number, now = new Date()): Row | null {
  const season = (db.prepare(`SELECT MAX(season) s FROM ratings_daily`).get() as Row).s as number;
  const t = db.prepare(`SELECT t.team_id id, t.school, ${CONF}, t.mascot, t.venue, t.city, t.state FROM teams t WHERE t.team_id = ?`).get(season, id) as Row | undefined;
  if (!t) return null;
  const trend = db.prepare(`SELECT date, net_rating net, rank_net rank FROM ratings_daily WHERE season = ? AND team_id = ? ORDER BY date`).all(season, id);
  return { ...t, season, rating: rating(db, season, id), trend, schedule: schedule(db, season, id), players: players(db, season, id), news: facts(db, id, new Date(now.getTime() - 14 * 86_400_000).toISOString(), 60) };
}

export function health(db: ReadDb): Row {
  const one = (sql: string) => Object.values(db.prepare(sql).get() as Row)[0];
  const seasons = db.prepare(`SELECT season, COUNT(*) games, SUM(status = 'final') final FROM games GROUP BY season ORDER BY season`).all();
  return {
    seasons,
    counts: {
      teams: one('SELECT COUNT(*) FROM teams'), games: one('SELECT COUNT(*) FROM games'), box_scores: one('SELECT COUNT(*) FROM game_team_stats'), line_rows: one('SELECT COUNT(*) FROM lines'),
      daily_ratings: one('SELECT COUNT(*) FROM ratings_daily'), player_seasons: one('SELECT COUNT(*) FROM player_season_stats'), forecasts: one('SELECT COUNT(*) FROM forecasts'),
      games_forecast: one(`SELECT COUNT(DISTINCT game_id) FROM forecasts WHERE snapshot_kind <> 'manual'`), news_facts: one('SELECT COUNT(*) FROM news_facts'), news_items: one('SELECT COUNT(*) FROM news_runs'),
    },
    latest: {
      ratings: one('SELECT MAX(date) FROM ratings_daily'), snapshot: one(`SELECT MAX(snapshot_utc) FROM forecasts WHERE snapshot_kind <> 'manual'`), graded: one('SELECT MAX(resolved_at) FROM forecasts'),
      news_fact: one('SELECT MAX(as_of) FROM news_facts'), news_run: one('SELECT MAX(processed_at) FROM news_runs'),
    },
  };
}

/** Route /cbb/api/<name>. Returns undefined for an unknown name. */
export function cbbApi(db: ReadDb, name: string, q: URLSearchParams): Row | null | undefined {
  if (name === 'board') return board(db, q.get('date') ?? undefined);
  if (name === 'game') return game(db, Number(q.get('id')));
  if (name === 'news') return news(db, Math.min(14, Math.max(1, Number(q.get('days') ?? 3))));
  if (name === 'results') return results(db);
  if (name === 'teams') return teams(db);
  if (name === 'team') return team(db, Number(q.get('id')));
  if (name === 'health') return health(db);
  return undefined;
}
