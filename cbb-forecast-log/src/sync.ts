/**
 * What gets pulled, and how. Every fetch is validated before anything is written; each window or season
 * block is written in its own transaction and recorded in sync_done once it can no longer change, so an
 * interrupted backfill (budget, network) resumes where it stopped and never pays for a finished window twice.
 */
import type { z } from 'zod';
import {
  AdjustedSchema, Cbbd, ConferenceSchema, EloSchema, GameLinesSchema, GamePlayersSchema, GameSchema, GameTeamSchema,
  PlayerSeasonSchema, RankingSchema, RatingHistorySchema, SrsSchema, TeamSchema, TeamSeasonSchema,
} from './cbbd';
import {
  type Db, isDone, markDone, storeConferences, storeGamePlayers, storeGames, storeGameTeams, storeLines, storePlayerSeason,
  storeRankings, storeRatingHistory, storeSnapshot, storeTeams, storeTeamSeason,
} from './db';
import { checkSeason, day, rangeQuery, seasonRange, today, windows } from './season';

/** A response this long may have been cut off by the API's row cap (not documented); the window is split and refetched. */
export const SPLIT_AT = 1000;
/** Windows that ended this many days ago are final: cached on disk and marked done. */
export const FINAL_AFTER_DAYS = 3;

type Win = { from: string; to: string };
export type Kind = 'games' | 'teams' | 'players' | 'lines';

const ENDPOINT: Record<Kind, { path: string; schema: z.ZodTypeAny; days: number }> = {
  games: { path: '/games', schema: GameSchema, days: 3 },
  teams: { path: '/games/teams', schema: GameTeamSchema, days: 3 },
  players: { path: '/games/players', schema: GamePlayersSchema, days: 1 },
  lines: { path: '/lines', schema: GameLinesSchema, days: 3 },
};

export const isFinal = (w: Win, now = new Date()) => w.to < day(today(now), -FINAL_AFTER_DAYS);

/** Fetch one date window; split it in half while a response looks capped. */
export async function fetchWindow<T>(api: Cbbd, schema: z.ZodType<T>, path: string, w: Win, cache: boolean): Promise<{ parsed: T[]; raw: unknown[] }> {
  const res = await api.list(schema, path, rangeQuery(w), cache);
  if (res.parsed.length < SPLIT_AT || w.from === w.to) return res;
  const days = Math.round((Date.parse(w.to) - Date.parse(w.from)) / 86_400_000) + 1;
  const mid = day(w.from, Math.floor(days / 2) - 1);
  const a = await fetchWindow(api, schema, path, { from: w.from, to: mid }, cache);
  const b2 = await fetchWindow(api, schema, path, { from: day(mid, 1), to: w.to }, cache);
  return { parsed: [...a.parsed, ...b2.parsed], raw: [...a.raw, ...b2.raw] };
}

function store(db: Db, kind: Kind, parsed: unknown[], raw: unknown[]): number {
  switch (kind) {
    case 'games':
      return storeGames(db, parsed as z.infer<typeof GameSchema>[], raw);
    case 'teams':
      return storeGameTeams(db, parsed as z.infer<typeof GameTeamSchema>[], raw);
    case 'players':
      return storeGamePlayers(db, parsed as z.infer<typeof GamePlayersSchema>[], raw);
    case 'lines':
      return storeLines(db, parsed as z.infer<typeof GameLinesSchema>[]);
  }
}

/** Pull one kind over a date range in its window size. Returns rows written. */
export async function syncRange(db: Db, api: Cbbd, kind: Kind, range: Win, opts: { season?: number; now?: Date; log?: (s: string) => void } = {}): Promise<number> {
  const { path, schema, days } = ENDPOINT[kind];
  let total = 0;
  for (const w of windows(range.from, range.to, days)) {
    const key = `${kind}:${w.from}..${w.to}`;
    if (isDone(db, key)) continue;
    const final = isFinal(w, opts.now);
    const { parsed, raw } = await fetchWindow(api, schema, path, w, final);
    if (opts.season !== undefined) checkSeason(opts.season, (parsed as { season?: number }[]).map((r) => r.season).filter((s): s is number => s !== undefined));
    const n = db.transaction(() => {
      const k = store(db, kind, parsed, raw);
      if (final) markDone(db, key, k);
      return k;
    })();
    total += n;
    opts.log?.(`${key}: ${n} rows`);
  }
  return total;
}

export async function syncTeams(db: Db, api: Cbbd, season: number): Promise<number> {
  const conf = await api.list(ConferenceSchema, '/conferences');
  const teams = await api.list(TeamSchema, '/teams', { season });
  return db.transaction(() => storeConferences(db, conf.parsed) + storeTeams(db, teams.parsed, teams.raw))();
}

/** Season-level tables. For a finished season the rating endpoints are end-of-season values (as_of = season end); they leak into any fit on that season. */
export async function syncSeasonTables(db: Db, api: Cbbd, season: number, asOf: string, cache: boolean, withPlayers = true): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const teamSeason = await api.list(TeamSeasonSchema, '/stats/team/season', { season, seasonType: 'regular' }, cache);
  let players = withPlayers ? await api.list(PlayerSeasonSchema, '/stats/player/season', { season, seasonType: 'regular' }, cache) : { parsed: [], raw: [] };
  if (players.parsed.length >= SPLIT_AT) {
    const confs = (db.prepare(`SELECT abbreviation FROM conferences WHERE abbreviation IS NOT NULL`).all() as { abbreviation: string }[]).map((c) => c.abbreviation);
    if (!confs.length) throw new Error('player season stats look capped and no conferences are stored to split by; run with teams first');
    const parts = { parsed: [] as typeof players.parsed, raw: [] as unknown[] };
    for (const c of confs) {
      const p = await api.list(PlayerSeasonSchema, '/stats/player/season', { season, seasonType: 'regular', conference: c }, cache);
      parts.parsed.push(...p.parsed);
      parts.raw.push(...p.raw);
    }
    players = parts;
  }
  const rankings = await api.list(RankingSchema, '/rankings', { season }, cache);
  const adj = await api.list(AdjustedSchema, '/ratings/adjusted', { season }, cache);
  const srs = await api.list(SrsSchema, '/ratings/srs', { season }, cache);
  const elo = await api.list(EloSchema, '/ratings/elo', { season }, cache);
  checkSeason(season, [...teamSeason.parsed, ...adj.parsed].map((r) => r.season));
  db.transaction(() => {
    out.team_season_stats = storeTeamSeason(db, 'regular', teamSeason.parsed, teamSeason.raw);
    if (withPlayers) out.player_season_stats = storePlayerSeason(db, 'regular', players.parsed, players.raw);
    out.rankings = storeRankings(db, rankings.parsed);
    out.adjusted = storeSnapshot(db, 'adjusted', asOf, adj.parsed, adj.raw);
    out.srs = storeSnapshot(db, 'srs', asOf, srs.parsed, srs.raw);
    out.elo = storeSnapshot(db, 'elo', asOf, elo.parsed, elo.raw);
  })();
  return out;
}

/** Daily point-in-time ratings, one call per date (all teams). Tier 2 covers the current season only. */
export async function syncRatingHistory(db: Db, api: Cbbd, season: number, range: Win, opts: { now?: Date; log?: (s: string) => void } = {}): Promise<number> {
  let total = 0;
  for (let d = range.from; d <= range.to; d = day(d, 1)) {
    const key = `ratings_history:${d}`;
    if (isDone(db, key)) continue;
    const final = isFinal({ from: d, to: d }, opts.now);
    const { parsed, raw } = await api.list(RatingHistorySchema, '/ratings/history', { season, date: d }, final);
    checkSeason(season, parsed.map((r) => r.season));
    const n = db.transaction(() => {
      const k = storeRatingHistory(db, parsed, raw);
      if (final) markDone(db, key, k);
      return k;
    })();
    total += n;
    opts.log?.(`${key}: ${n} rows`);
  }
  return total;
}

/** Whole season: teams, every game, team box scores, lines (and player box scores with players), then season tables. */
export async function backfillSeason(db: Db, api: Cbbd, season: number, opts: { players?: boolean; now?: Date; log?: (s: string) => void } = {}): Promise<Record<string, number>> {
  const now = opts.now ?? new Date();
  const r = seasonRange(season);
  const range = { from: r.from, to: r.to < today(now) ? r.to : day(today(now), -1) };
  const out: Record<string, number> = {};
  out.team_list = await syncTeams(db, api, season); // `teams` below is the box scores
  for (const kind of ['games', 'teams', 'lines', ...(opts.players ? ['players'] : [])] as Kind[]) {
    out[kind] = await syncRange(db, api, kind, range, { season, now, log: opts.log });
  }
  const finished = r.to < day(today(now), -FINAL_AFTER_DAYS);
  Object.assign(out, await syncSeasonTables(db, api, season, finished ? r.to : today(now), finished));
  return out;
}

/** The daily cron: recent and upcoming games, box scores, lines, today's ratings. About 16 calls; player season stats on Mondays only (they can take a call per conference). */
export async function daily(db: Db, api: Cbbd, season: number, opts: { players?: boolean; now?: Date; log?: (s: string) => void } = {}): Promise<Record<string, number>> {
  const now = opts.now ?? new Date();
  const t = today(now);
  const out: Record<string, number> = {};
  out.games = await syncRange(db, api, 'games', { from: day(t, -3), to: day(t, 7) }, { season, now, log: opts.log });
  out.teams = await syncRange(db, api, 'teams', { from: day(t, -3), to: day(t, -1) }, { season, now, log: opts.log });
  out.lines = await syncRange(db, api, 'lines', { from: day(t, -3), to: day(t, 7) }, { season, now, log: opts.log });
  if (opts.players) out.players = await syncRange(db, api, 'players', { from: day(t, -2), to: day(t, -1) }, { season, now, log: opts.log });
  out.ratings_history = await syncRatingHistory(db, api, season, { from: day(t, -1), to: t }, { now, log: opts.log });
  Object.assign(out, await syncSeasonTables(db, api, season, t, false, now.getUTCDay() === 1));
  return out;
}
