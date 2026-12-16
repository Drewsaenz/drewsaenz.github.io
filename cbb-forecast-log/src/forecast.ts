/**
 * Phase 2 jobs: snapshot (morning | pregame | manual), resolve, and the scoring the report prints.
 *
 * snapshot morning  10:00 CT every day (window 10:00-14:00): every open Kalshi market for a game tipping later today
 *                   (Central date), after the books post. Refused outside the window unless --force (then logged manual).
 * snapshot pregame  every 30 min: markets for games tipping in the next 90 min that have no pregame row yet.
 * snapshot manual   ad hoc, every open market; never scored.
 * One snapshot per game and kind: a game that already has rows of a kind gets no more of that kind.
 * Fresh inputs first (fail loud, write nothing): CBBD games and lines for today and tomorrow, today's ratings if missing,
 * Kalshi's open markets. Read-only everywhere; no orders, no Kalshi auth.
 */
import { recordChecks, recordResearch } from '../../cfb-forecast-log/src/research';
import { DATA_DIR } from './paths';
import { PROVIDERS } from './model/data';
import type { Db } from './db';
import { type Cbbd } from './cbbd';
import { listOpenMarkets, loadAliases, mapMarkets, resolveTeam, cents, type Mapped } from './kalshi';
import { POLY_SERIES, listPolyEvents, mapPolyEvents, polyPrice, type PolyQuote } from './polymarket';
import { type Avail, type TeamAvail, loadAvail, predictV3, predictV4, teamAvail } from './model/avail';
import { NetRatings, ratingDateFor, spreadFor } from './model/data';
import { brier, logLoss } from './model/math';
import { homeIndicator, loadModel, predictAnchor, predictV1, vegasProb, type Model } from './model/v1';
import { day, seasonFor } from './season';
import { syncRange, syncRatingHistory } from './sync';

export type Kind = 'morning' | 'pregame' | 'manual';
export const KINDS: Kind[] = ['morning', 'pregame', 'manual'];
export const PREGAME_WINDOW_MS = 90 * 60_000;
/** The morning window, Central time (minutes after midnight). */
export const MORNING = { from: 10 * 60, to: 14 * 60, label: '10:00 to 14:00 Central' };

const chi = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Central date (YYYY-MM-DD) and minutes after midnight. */
export function central(d: Date): { date: string; minutes: number } {
  const p: Record<string, string> = {};
  for (const x of chi.formatToParts(d)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
export const inMorningWindow = (now: Date) => {
  const m = central(now).minutes;
  return m >= MORNING.from && m < MORNING.to;
};

interface StoredGame {
  game_id: number;
  season: number;
  start_utc: string;
  status: string;
  neutral_site: number;
  home_team_id: number;
  home_team: string;
  away_team_id: number;
  away_team: string;
  home_elo_start: number | null;
  away_elo_start: number | null;
}

/** Which mapped markets a kind covers at `now`, before the one-snapshot-per-game rule. */
export function selectFor(kind: Kind, mapped: Mapped[], games: Map<number, StoredGame>, now: Date): Mapped[] {
  const today = central(now).date;
  return mapped.filter(({ game }) => {
    const g = games.get(game.game_id)!;
    const kick = Date.parse(g.start_utc);
    if (kick <= now.getTime() || g.status !== 'scheduled') return false;
    if (kind === 'morning') return central(new Date(kick)).date === today;
    if (kind === 'pregame') return kick - now.getTime() <= PREGAME_WINDOW_MS;
    return true;
  });
}

export function gamesWithKind(db: Db, kind: string): Set<number> {
  return new Set(db.prepare('SELECT DISTINCT game_id FROM forecasts WHERE snapshot_kind = ?').pluck().all(kind) as number[]);
}

export async function snapshot(db: Db, api: Cbbd, kind: Kind, opts: { now?: Date; rowKind?: Kind; log: (s: string) => void; warn: (s: string) => void; fetchImpl?: typeof fetch; model?: Model; avail?: Avail }): Promise<{ inserted: number; selected: number }> {
  const now = opts.now ?? new Date();
  const rowKind = opts.rowKind ?? kind;
  const model = opts.model ?? loadModel();
  const avail = opts.avail ?? loadAvail();
  const season = seasonFor(now);
  const t = now.toISOString().slice(0, 10);

  // Pregame: decide from stored games whether anything is due before spending CBBD calls.
  const storedSoon = db.prepare(`SELECT COUNT(*) FROM games WHERE status = 'scheduled' AND start_utc > ? AND start_utc <= ?`).pluck().get(now.toISOString(), new Date(now.getTime() + PREGAME_WINDOW_MS).toISOString()) as number;
  if (kind === 'pregame' && storedSoon === 0) {
    opts.log('no game tips in the next 90 min; nothing to snapshot');
    return { inserted: 0, selected: 0 };
  }

  // Fresh CBBD data: today's and tomorrow's games and lines; today's ratings if not stored yet.
  await syncRange(db, api, 'games', { from: t, to: day(t, 1) }, { season, now });
  await syncRange(db, api, 'lines', { from: t, to: day(t, 1) }, { season, now });
  const rdate = ratingDateFor(now.toISOString());
  const haveRatings = db.prepare('SELECT COUNT(*) FROM ratings_daily WHERE season = ? AND date = ?').pluck().get(season, rdate) as number;
  if (haveRatings < 300) await syncRatingHistory(db, api, season, { from: rdate, to: rdate }, { now });

  const markets = await listOpenMarkets(opts.fetchImpl);
  const observed = (opts.now ?? new Date()).toISOString();
  opts.log(`Kalshi: ${markets.length} open markets`);
  const games = new Map((db.prepare(`SELECT game_id, season, start_utc, status, neutral_site, home_team_id, home_team, away_team_id, away_team, home_elo_start, away_elo_start FROM games WHERE season = ?`).all(season) as StoredGame[]).map((g) => [g.game_id, g]));
  const teams = new Set(db.prepare('SELECT school FROM teams').pluck().all() as string[]);
  const mapped = mapMarkets(markets, [...games.values()], teams, loadAliases(), opts.warn);

  // Polymarket: a second market price. Never a reason to lose the snapshot.
  let poly = new Map<number, PolyQuote>();
  try {
    const events = await listPolyEvents(POLY_SERIES.cbb, new Date(now.getTime() - 12 * 3_600_000).toISOString(), new Date(now.getTime() + 4 * 86_400_000).toISOString(), opts.fetchImpl);
    const aliases = loadAliases();
    const mp = mapPolyEvents(events, [...games.values()], (s) => resolveTeam(s, teams, aliases));
    poly = mp.quotes;
    opts.log(`Polymarket: ${events.length} events, ${poly.size} matched to games${mp.unmatched.length ? `, ${mp.unmatched.length} not matched` : ''}`);
  } catch (e) {
    opts.warn(`Polymarket prices unavailable (${(e as Error).message}); poly columns left empty`);
  }

  const wanted = selectFor(kind, mapped, games, new Date(observed));
  const taken = rowKind === 'manual' ? new Set<number>() : gamesWithKind(db, rowKind);
  const selected = wanted.filter((m) => !taken.has(m.game.game_id));
  const done = new Set(wanted.filter((m) => taken.has(m.game.game_id)).map((m) => m.game.game_id));
  opts.log(`${selected.length} market(s) selected for ${kind}${done.size ? `; ${done.size} game(s) already have a ${rowKind} snapshot` : ''}`);

  // Ratings must be today's: a morning snapshot on stale ratings writes nothing; pregame and manual warn.
  const nr = new NetRatings(db);
  const snapshot_utc = now.toISOString();
  const availCache = new Map<number, TeamAvail>();
  const availOf = (teamId: number) => availCache.get(teamId) ?? availCache.set(teamId, teamAvail(db, avail, season, teamId, snapshot_utc)).get(teamId)!;
  const rows: Record<string, unknown>[] = [];
  let staleTeams = 0;
  for (const m of selected) {
    const g = games.get(m.game.game_id)!;
    const yesHome = m.yes_team === g.home_team;
    const [yesId, oppId] = yesHome ? [g.home_team_id, g.away_team_id] : [g.away_team_id, g.home_team_id];
    const [eloY, eloO] = yesHome ? [g.home_elo_start, g.away_elo_start] : [g.away_elo_start, g.home_elo_start];
    const ny = nr.get(season, yesId, snapshot_utc, 3);
    const no = nr.get(season, oppId, snapshot_utc, 3);
    if ((ny && ny.date !== rdate) || (no && no.date !== rdate)) staleTeams++;
    const pred = predictV1(model, { h: homeIndicator(m.yes_team, g.home_team, g.neutral_site === 1), elo: eloY !== null && eloO !== null ? [eloY, eloO] : null, net: ny && no ? [ny.net, no.net] : null });
    if (!pred) {
      opts.warn(`skip ${m.market.ticker}: no Elo and no net rating for ${m.yes_team}`);
      continue;
    }
    const spread = spreadFor(db, g.game_id);
    const pv = spread === null ? null : vegasProb(model, spread, yesHome);
    const bid = cents(m.market.yes_bid_dollars);
    const ask = cents(m.market.yes_ask_dollars);
    const quoted = bid !== null && ask !== null && ask > 0;
    const base = { game_id: g.game_id, ticker: m.market.ticker, snapshot_kind: rowKind, snapshot_utc, yes_bid: bid, yes_ask: ask, market_mid: quoted ? (bid! + ask!) / 200 : null, vegas_spread: spread, vegas_prob: pv, ...polyPrice(poly.get(g.game_id), m.yes_team) };
    rows.push({ ...base, model_version: model.model_version, my_prob: pred.prob });
    const p2 = predictAnchor(model, pred.prob, pv);
    rows.push({ ...base, model_version: model.anchor_version, my_prob: p2 });
    const ay = availOf(yesId);
    const ao = availOf(oppId);
    const p3 = predictV3(model, avail, pred.prob, ay, ao);
    const p4 = predictV4(model, avail, pred.prob, pv, ay, ao, rowKind);
    rows.push({ ...base, model_version: avail.v3_version, my_prob: p3 });
    rows.push({ ...base, model_version: avail.v4_version, my_prob: p4 });
    opts.log(`${m.market.ticker}: ${m.yes_team} v1=${pred.prob.toFixed(3)} (elo ${pred.elo?.toFixed(3) ?? '-'}, net ${pred.net?.toFixed(3) ?? '-'}) v2=${p2.toFixed(3)} v3=${p3.toFixed(3)} v4=${p4.toFixed(3)} mkt=${base.market_mid?.toFixed(3) ?? 'n/a'} poly=${base.poly_mid?.toFixed(3) ?? 'n/a'} vegas=${pv?.toFixed(3) ?? 'n/a'}`);
  }
  if (staleTeams > 0) {
    const msg = `${staleTeams} market(s) priced on net ratings older than ${rdate}: today's ratings are not posted yet`;
    if (kind === 'morning' && rowKind === 'morning') throw new Error(`${msg}. Nothing written; run \`npm run ratings:history\` and the snapshot again inside its window.`);
    opts.warn(msg);
  }
  const quotedRows = rows.filter((r) => r.market_mid !== null).length;
  if (rows.length > 0 && quotedRows * 2 < rows.length) throw new Error(`only ${quotedRows} of ${rows.length} rows have a Kalshi bid/ask; refusing to write a snapshot without market prices`);

  const insert = db.prepare(`INSERT ${rowKind === 'manual' ? '' : 'OR IGNORE'} INTO forecasts
    (game_id, ticker, snapshot_kind, snapshot_utc, model_version, my_prob, yes_bid, yes_ask, market_mid, vegas_spread, vegas_prob, poly_bid, poly_ask, poly_mid, poly_slug)
    VALUES (@game_id, @ticker, @snapshot_kind, @snapshot_utc, @model_version, @my_prob, @yes_bid, @yes_ask, @market_mid, @vegas_spread, @vegas_prob, @poly_bid, @poly_ask, @poly_mid, @poly_slug)`);
  const upMarket = db.prepare(`INSERT INTO markets (ticker, game_id, yes_team, close_utc) VALUES (?, ?, ?, ?)
    ON CONFLICT(ticker) DO UPDATE SET game_id = excluded.game_id, yes_team = excluded.yes_team, close_utc = excluded.close_utc`);
  let inserted = 0;
  db.transaction(() => {
    for (const m of selected) upMarket.run(m.market.ticker, m.game.game_id, m.yes_team, m.market.close_time ?? null);
    for (const r of rows) inserted += insert.run(r).changes;
    if (rowKind === 'pregame') recordChecks(db, wanted.map(({game,market}) => ({
      game_id:game.game_id, start:game.start_utc, ticker:market.ticker,
      bid:cents(market.yes_bid_dollars),ask:cents(market.yes_ask_dollars),
    })), observed);
    recordResearch(db, {
      sport:'cbb',season,at:snapshot_utc,kind:rowKind,logFile:DATA_DIR+'/jobs.log',warn:opts.warn,
      games:selected.map(m=>games.get(m.game.game_id)!),
      book:id=>{
        const ls = db.prepare('SELECT provider,over_under AS total FROM lines WHERE game_id=? AND spread IS NOT NULL ORDER BY provider').all(id) as {provider:string;total:number|null}[];
        return PROVIDERS.map(name=>ls.find(l=>l.provider===name)).find(Boolean) ?? ls[0];
      },
      inputs:({game_id})=>{
        const g=games.get(game_id)!;
        return {observed, teams:[g.home_team_id,g.away_team_id].map(id=>({
          id, availability:availOf(id), net:nr.get(season,id,snapshot_utc,3),
          elo:id===g.home_team_id?g.home_elo_start:g.away_elo_start,
          facts:db.prepare('SELECT id,as_of,extracted_at FROM news_facts WHERE team_id=? AND as_of<=? AND extracted_at<=?').all(id,snapshot_utc,snapshot_utc),
        }))};
      },
    });
  })();
  opts.log(`forecasts: ${inserted} inserted, ${rows.length - inserted} already present; CBBD calls ${api.calls}`);
  return { inserted, selected: selected.length };
}

/** Grade pending rows from stored games (the daily sync keeps them current). Void: cancelled, or tip moved 3+ hours after a pregame row / to another day after a morning row. */
export function resolve(db: Db, now = new Date()): { graded: number; voided: number; waiting: number } {
  const pending = db
    .prepare(`SELECT f.id, f.snapshot_kind, f.snapshot_utc, m.yes_team, g.status, g.start_utc, g.home_team, g.home_points, g.away_points
      FROM forecasts f JOIN markets m ON m.ticker = f.ticker JOIN games g ON g.game_id = f.game_id
      WHERE f.outcome IS NULL AND f.id NOT IN (SELECT forecast_id FROM forecast_voids)`)
    .all() as { id: number; snapshot_kind: string; snapshot_utc: string; yes_team: string; status: string; start_utc: string; home_team: string; home_points: number | null; away_points: number | null }[];
  const grade = db.prepare('UPDATE forecasts SET outcome = ?, resolved_at = ? WHERE id = ?');
  const voidRow = db.prepare('INSERT OR IGNORE INTO forecast_voids (forecast_id, reason, voided_at) VALUES (?, ?, ?)');
  const at = now.toISOString();
  let graded = 0;
  let voided = 0;
  let waiting = 0;
  db.transaction(() => {
    for (const p of pending) {
      const lead = Date.parse(p.start_utc) - Date.parse(p.snapshot_utc);
      if (lead <= 0) voided += voidRow.run(p.id, 'snapshot at or after revised tip', at).changes
      else if (p.snapshot_kind === 'pregame' && lead > 3 * 3_600_000) voided += voidRow.run(p.id, 'tip moved after the pregame snapshot', at).changes;
      else if (p.snapshot_kind === 'morning' && lead > 24 * 3_600_000) voided += voidRow.run(p.id, 'game moved to a later day after the morning snapshot', at).changes;
      else if (p.status === 'cancelled' || (p.status !== 'final' && now.getTime() - Date.parse(p.start_utc) > 4 * 86_400_000)) voided += voidRow.run(p.id, `not played (${p.status})`, at).changes;
      else if (p.status === 'final' && p.home_points !== null && p.away_points !== null && p.home_points !== p.away_points) {
        grade.run((p.home_points > p.away_points) === (p.yes_team === p.home_team) ? 1 : 0, at, p.id);
        graded++;
      } else waiting++;
    }
  })();
  return { graded, voided, waiting };
}

export interface ScoreRow {
  kind: string;
  model: string;
  n: number;
  model_brier: number;
  kalshi_brier: number | null;
  vegas_brier: number | null;
  model_ll: number;
  n_vegas: number;
  poly_brier: number | null;
  n_poly: number;
}

/** Brier and log loss per kind and model, one market per game (the alphabetically first ticker), voids left out. */
export function scores(db: Db, since = '0000'): ScoreRow[] {
  const rows = db
    .prepare(`SELECT f.snapshot_kind kind, f.model_version model, f.game_id, f.ticker, f.my_prob p, f.market_mid k, f.vegas_prob v, f.poly_mid pm, f.outcome y
      FROM forecasts f WHERE f.outcome IS NOT NULL AND f.snapshot_kind <> 'manual' AND f.snapshot_utc >= ?
        AND f.id NOT IN (SELECT forecast_id FROM forecast_voids)
        AND f.ticker = (SELECT MIN(x.ticker) FROM forecasts x WHERE x.game_id = f.game_id AND x.snapshot_kind=f.snapshot_kind AND x.model_version=f.model_version AND x.outcome IS NOT NULL AND x.id NOT IN (SELECT forecast_id FROM forecast_voids))`)
    .all(since) as { kind: string; model: string; p: number; k: number | null; v: number | null; pm: number | null; y: number }[];
  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(`${r.kind}|${r.model}`, [...(groups.get(`${r.kind}|${r.model}`) ?? []), r]);
  return [...groups].map(([key, rs]) => {
    const [kind, model] = key.split('|');
    const withK = rs.filter((r) => r.k !== null);
    const withV = rs.filter((r) => r.v !== null);
    const withP = rs.filter((r) => r.pm !== null);
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    return {
      kind,
      model,
      n: rs.length,
      model_brier: avg(rs.map((r) => brier(r.p, r.y)))!,
      kalshi_brier: avg(withK.map((r) => brier(r.k!, r.y))),
      vegas_brier: avg(withV.map((r) => brier(r.v!, r.y))),
      model_ll: avg(rs.map((r) => logLoss(r.p, r.y)))!,
      n_vegas: withV.length,
      poly_brier: avg(withP.map((r) => brier(r.pm!, r.y))),
      n_poly: withP.length,
    };
  });
}
