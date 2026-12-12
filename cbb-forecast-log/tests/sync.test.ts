import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BudgetExceeded, Cbbd } from '../src/cbbd';
import { openDb } from '../src/db';
import { checkSeason, rangeQuery, seasonFor, seasonRange, windows } from '../src/season';
import { daily, fetchWindow, SPLIT_AT, syncRange } from '../src/sync';
import { GameSchema } from '../src/cbbd';

// ---- fixtures shaped like the official client's types (cbbd 1.32.1) ----
const unit = { possessions: 70, rating: 110.5, points: { total: 77, fastBreak: 9, offTurnovers: 12, inPaint: 30 }, fourFactors: { freeThrowRate: 0.3, offensiveReboundPct: 0.31, turnoverRatio: 0.15, effectiveFieldGoalPct: 0.54 }, assists: 14 };
const game = (id: number, date: string, season = 2026) => ({
  id, sourceId: String(id), seasonLabel: '2025-26', season, seasonType: 'regular', startDate: `${date}T23:00:00.000Z`, startTimeTbd: false, neutralSite: false,
  conferenceGame: false, gameType: 'STD', tournament: null, gameNotes: null, status: 'final', attendance: 9000,
  homeTeamId: 1, homeTeam: 'Texas', homeConferenceId: 9, homeConference: 'SEC', homeSeed: null, homePoints: 77, homePeriodPoints: [40, 37], homeWinner: true, homeTeamEloStart: 1700, homeTeamEloEnd: 1710,
  awayTeamId: 2, awayTeam: 'Baylor', awayConferenceId: 4, awayConference: 'Big 12', awaySeed: null, awayPoints: 70, awayPeriodPoints: [30, 40], awayWinner: false, awayTeamEloStart: 1650, awayTeamEloEnd: 1640,
  excitement: 5, venueId: 3, venue: 'Moody Center', city: 'Austin', state: 'TX',
});
const boxTeam = (gameId: number, teamId: number) => ({ gameId, season: 2026, seasonLabel: '2025-26', teamId, team: teamId === 1 ? 'Texas' : 'Baylor', opponentId: 3 - teamId, isHome: teamId === 1, pace: 69.5, teamStats: unit, opponentStats: unit });
const lines = (gameId: number) => ({ gameId, season: 2026, lines: [{ provider: 'ESPN Bet', spread: -6.5, overUnder: 145.5, homeMoneyline: -260, awayMoneyline: 210, spreadOpen: -5.5, overUnderOpen: 147 }] });
const hist = (date: string) => [{ season: 2026, date, teamId: 1, team: 'Texas', conference: 'SEC', series: 'published', games: 9, offensiveRating: 118, defensiveRating: 97, netRating: 21, srs: 15.2, rankings: { net: 12, defense: 20, offense: 10 }, netRatingChange: { thirtyDays: null, sevenDays: 1, oneDay: 0 } }];

type Route = (url: URL) => unknown;
function fakeApi(route: Route, opts: { maxCalls?: number } = {}) {
  const seen: { url: URL; auth: string | null }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
    const body = route(url);
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const api = new Cbbd({ key: 'k', cacheDir: null, fetchImpl, sleep: async () => {}, maxCalls: opts.maxCalls ?? 1000 });
  return { api, seen };
}

test('season dates and windows', () => {
  assert.deepEqual(seasonRange(2026), { from: '2025-11-01', to: '2026-04-30' });
  assert.equal(seasonFor(new Date('2026-12-12T00:00:00Z')), 2027);
  assert.equal(seasonFor(new Date('2026-03-15T00:00:00Z')), 2026);
  assert.deepEqual(windows('2025-11-01', '2025-11-07', 3), [{ from: '2025-11-01', to: '2025-11-03' }, { from: '2025-11-04', to: '2025-11-06' }, { from: '2025-11-07', to: '2025-11-07' }]);
  assert.deepEqual(rangeQuery({ from: '2025-11-01', to: '2025-11-03' }), { startDateRange: '2025-11-01T00:00:00Z', endDateRange: '2025-11-03T23:59:59Z' });
  assert.throws(() => checkSeason(2026, [2026, 2025]), /season numbering assumption/);
});

test('client sends the bearer key, retries a 500, stops at the call budget', async () => {
  let n = 0;
  const { api, seen } = fakeApi(() => (++n === 1 ? new Response('boom', { status: 500 }) : []), { maxCalls: 3 });
  await api.get('/games');
  assert.equal(seen[0].auth, 'Bearer k');
  assert.equal(api.calls, 2);
  await api.get('/games');
  await assert.rejects(api.get('/games'), BudgetExceeded);
});

test('a 401 explains the key problem', async () => {
  const { api } = fakeApi(() => new Response('no', { status: 401 }));
  await assert.rejects(api.get('/games'), /Check CBBD_API_KEY/);
});

test('a window that looks capped is split and refetched', async () => {
  const { api, seen } = fakeApi((url) => {
    const a = url.searchParams.get('startDateRange')!.slice(0, 10);
    const b = url.searchParams.get('endDateRange')!.slice(0, 10);
    const days = (Date.parse(b) - Date.parse(a)) / 86_400_000;
    return days >= 1 ? Array.from({ length: SPLIT_AT }, (_, i) => game(i + 1, a)) : [game(Number(a.replace(/-/g, '')), a)];
  });
  const r = await fetchWindow(api, GameSchema, '/games', { from: '2025-11-01', to: '2025-11-03' }, false);
  assert.equal(r.parsed.length, 3); // three one-day windows after splitting
  assert.ok(seen.length >= 4);
});

test('finished windows are stored once and never fetched again; recent ones are refreshed', async () => {
  const db = openDb(':memory:');
  const { api, seen } = fakeApi((url) => (url.pathname === '/games' ? [game(1, url.searchParams.get('startDateRange')!.slice(0, 10))] : []));
  const now = new Date('2025-11-20T12:00:00Z');
  await syncRange(db, api, 'games', { from: '2025-11-01', to: '2025-11-06' }, { season: 2026, now });
  const first = seen.length;
  await syncRange(db, api, 'games', { from: '2025-11-01', to: '2025-11-06' }, { season: 2026, now });
  assert.equal(seen.length, first);
  const g = db.prepare(`SELECT home_team, home_elo_start, status, json_extract(raw, '$.attendance') att FROM games WHERE game_id = 1`).get() as Record<string, unknown>;
  assert.deepEqual(g, { home_team: 'Texas', home_elo_start: 1700, status: 'final', att: 9000 });
  await syncRange(db, api, 'games', { from: '2025-11-18', to: '2025-11-20' }, { season: 2026, now });
  await syncRange(db, api, 'games', { from: '2025-11-18', to: '2025-11-20' }, { season: 2026, now });
  assert.equal(seen.length, first + 2);
});

test('a season mismatch fails loud and writes nothing', async () => {
  const db = openDb(':memory:');
  const { api } = fakeApi(() => [game(1, '2025-11-02', 2025)]);
  await assert.rejects(syncRange(db, api, 'games', { from: '2025-11-01', to: '2025-11-03' }, { season: 2026, now: new Date('2026-01-01T00:00:00Z') }), /season numbering/);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM games').get() as { n: number }).n, 0);
});

test('daily: games, box scores, lines, rating history and the season tables', async () => {
  const db = openDb(':memory:');
  const { api } = fakeApi((url) => {
    const d = url.searchParams.get('startDateRange')?.slice(0, 10) ?? '2025-12-10';
    switch (url.pathname) {
      case '/games': return [game(Number(d.replace(/-/g, '')), d)];
      case '/games/teams': return [boxTeam(Number(d.replace(/-/g, '')), 1), boxTeam(Number(d.replace(/-/g, '')), 2)];
      case '/lines': return [lines(Number(d.replace(/-/g, '')))];
      case '/ratings/history': return hist(url.searchParams.get('date')!);
      case '/stats/team/season': return [{ season: 2026, seasonLabel: '2025-26', teamId: 1, team: 'Texas', conference: 'SEC', games: 9, wins: 8, losses: 1, totalMinutes: 360, pace: 70, teamStats: unit, opponentStats: unit }];
      case '/rankings': return [{ season: 2026, seasonType: 'regular', week: 6, pollDate: '2025-12-08', pollType: 'AP Top 25', teamId: 1, team: 'Texas', conference: 'SEC', ranking: 11, points: 700, firstPlaceVotes: 0 }];
      case '/ratings/adjusted': return [{ season: 2026, teamId: 1, team: 'Texas', conference: 'SEC', offensiveRating: 118, defensiveRating: 97, netRating: 21, rankings: { net: 12, defense: 20, offense: 10 } }];
      case '/ratings/srs': return [{ season: 2026, teamId: 1, team: 'Texas', conference: 'SEC', rating: 15.2 }];
      case '/ratings/elo': return [{ season: 2026, teamId: 1, team: 'Texas', conference: 'SEC', elo: 1710 }];
      default: return [];
    }
  });
  const out = await daily(db, api, 2026, { now: new Date('2025-12-12T12:00:00Z') });
  assert.equal(out.games, 4);
  assert.equal(out.teams, 2);
  assert.equal(out.ratings_history, 2);
  assert.equal(out.adjusted, 1);
  assert.ok(api.calls <= 20, `daily used ${api.calls} calls`);
  const t = db.prepare(`SELECT off_rating, efg, possessions FROM game_team_stats LIMIT 1`).get();
  assert.deepEqual(t, { off_rating: 110.5, efg: 0.54, possessions: 70 });
  const l = db.prepare(`SELECT spread, home_moneyline FROM lines LIMIT 1`).get();
  assert.deepEqual(l, { spread: -6.5, home_moneyline: -260 });
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM ratings_daily`).get() as { n: number }).n, 2);
  assert.equal((db.prepare(`SELECT value FROM ratings_snapshots WHERE source = 'elo'`).get() as { value: number }).value, 1710);
});
