import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/db';
import { central, inMorningWindow, resolve, scores, selectFor } from '../src/forecast';
import { cents, mapMarkets, resolveTeam, tickerDate, type Market } from '../src/kalshi';
import { ratingDateFor } from '../src/model/data';
import { fitLogistic, sigmoid, spreadToHomeProb } from '../src/model/math';
import { type Model, homeIndicator, predictAnchor, predictV1, vegasProb } from '../src/model/v1';

const mk = (ticker: string, team: string, bid = '0.5400', ask = '0.5600'): Market => ({ ticker, event_ticker: ticker.split('-').slice(0, 2).join('-'), title: `${team} wins`, yes_sub_title: team, status: 'active', yes_bid_dollars: bid, yes_ask_dollars: ask });

test('Kalshi names resolve: alias, exact, St. = State; ticker dates and cents', () => {
  const schools = ['Ohio State', 'Seattle U', 'Kent State', 'Miami', 'Miami (OH)'];
  assert.equal(resolveTeam('Ohio St.', schools, {}), 'Ohio State');
  assert.equal(resolveTeam('Seattle', schools, { Seattle: 'Seattle U' }), 'Seattle U');
  assert.equal(resolveTeam('Miami (OH)', schools, {}), 'Miami (OH)');
  assert.equal(resolveTeam('Miami (FL)', schools, {}), null);
  assert.equal(tickerDate('KXNCAAMBGAME-26DEC15PEAYSEA-SEA'), '2026-12-15');
  assert.equal(cents('0.5400'), 54);
  assert.equal(cents(null), null);
});

test('mapMarkets: both mirror markets map to one game; non-D1 skipped; unknown fails', () => {
  const games = [{ game_id: 1, start_utc: '2026-12-16T01:00:00Z', home_team: 'Seattle U', away_team: 'Austin Peay' }];
  const teams = new Set(['Seattle U', 'Austin Peay', 'Kent State']);
  const warns: string[] = [];
  const out = mapMarkets([mk('KXNCAAMBGAME-26DEC15PEAYSEA-SEA', 'Seattle'), mk('KXNCAAMBGAME-26DEC15PEAYSEA-PEAY', 'Austin Peay'), mk('KXNCAAMBGAME-26DEC15ALLKENT-ALL', 'Allen'), mk('KXNCAAMBGAME-26DEC15ALLKENT-KENT', 'Kent St.')], games, teams, { Seattle: 'Seattle U' }, (s) => warns.push(s));
  assert.deepEqual(out.map((m) => [m.game.game_id, m.yes_team]), [[1, 'Seattle U'], [1, 'Austin Peay']]);
  assert.equal(warns.length, 1);
  assert.throws(() => mapMarkets([mk('KXNCAAMBGAME-26DEC15XY-X', 'Nowhere'), mk('KXNCAAMBGAME-26DEC15XY-Y', 'Elsewhere')], games, teams, {}, () => {}), /unmapped/);
  // A real pair with no stored game fails too: no guessing.
  assert.throws(() => mapMarkets([mk('KXNCAAMBGAME-26DEC20KENTSEA-KENT', 'Kent St.'), mk('KXNCAAMBGAME-26DEC20KENTSEA-SEA', 'Seattle')], games, teams, { Seattle: 'Seattle U' }, () => {}), /0 CBBD games/);
});

test('morning window and Central dates', () => {
  assert.equal(inMorningWindow(new Date('2026-12-12T16:00:00Z')), true); // 10:00 CST
  assert.equal(inMorningWindow(new Date('2026-12-12T15:59:00Z')), false);
  assert.equal(inMorningWindow(new Date('2026-12-12T20:00:00Z')), false); // 14:00
  assert.equal(central(new Date('2026-12-13T04:30:00Z')).date, '2026-12-12'); // a 10:30 pm CT tip is the same day
});

test('selectFor: morning = later today (Central), pregame = within 90 min', () => {
  const g = (id: number, start: string) => [id, { game_id: id, season: 2027, start_utc: start, status: 'scheduled', neutral_site: 0, home_team_id: 1, home_team: 'A', away_team_id: 2, away_team: 'B', home_elo_start: 1600, away_elo_start: 1500 }] as const;
  const games = new Map([g(1, '2026-12-12T17:00:00Z'), g(2, '2026-12-13T04:00:00Z'), g(3, '2026-12-13T18:00:00Z'), g(4, '2026-12-12T15:00:00Z')]);
  const mapped = [1, 2, 3, 4].map((id) => ({ market: mk(`KX-26DEC12-${id}`, 'A'), game: { game_id: id, start_utc: games.get(id)!.start_utc, home_team: 'A', away_team: 'B' }, yes_team: 'A' }));
  const now = new Date('2026-12-12T16:00:00Z');
  assert.deepEqual(selectFor('morning', mapped, games, now).map((m) => m.game.game_id), [1, 2]);
  assert.deepEqual(selectFor('pregame', mapped, games, now).map((m) => m.game.game_id), [1]);
  assert.deepEqual(selectFor('manual', mapped, games, now).map((m) => m.game.game_id), [1, 2, 3]);
});

test('rating date: a CBBD rating dated D covers games before 10:00 UTC on D', () => {
  assert.equal(ratingDateFor('2026-12-12T09:59:00Z'), '2026-12-11');
  assert.equal(ratingDateFor('2026-12-12T10:00:00Z'), '2026-12-12');
  assert.equal(ratingDateFor('2026-12-13T02:00:00Z'), '2026-12-12');
});

const model: Model = {
  model_version: 'v1-blend', anchor_version: 'v2-anchor', fitted_at: 'x', clamp: [0.02, 0.98],
  elo: { b_diff: 0.0044, b_home: 0.6, n: 1, seasons: 'x', log_loss: 0 }, net: { b_diff: 0.09, b_home: 0.7, n: 1, seasons: 'x', log_loss: 0 },
  vegas_sd: 10.7, anchor: { a_vegas: 0.93, b_model: 0.1, n: 1, seasons: 'x' },
};

test('mirror markets sum to 1 for v1, v2 and Vegas', () => {
  for (const neutral of [false, true]) {
    const a = predictV1(model, { h: homeIndicator('A', 'A', neutral), elo: [1650, 1500], net: [12, 3] })!;
    const b = predictV1(model, { h: homeIndicator('B', 'A', neutral), elo: [1500, 1650], net: [3, 12] })!;
    assert.ok(Math.abs(a.prob + b.prob - 1) < 1e-12);
    const va = vegasProb(model, -6.5, true);
    const vb = vegasProb(model, -6.5, false);
    assert.ok(Math.abs(va + vb - 1) < 1e-12);
    assert.ok(Math.abs(predictAnchor(model, a.prob, va) + predictAnchor(model, b.prob, vb) - 1) < 1e-12);
  }
  assert.ok(spreadToHomeProb(-7, 10.7) > 0.7);
  assert.equal(predictV1(model, { h: 0, elo: null, net: null }), null);
});

test('fitLogistic recovers a known slope with no intercept', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const s = Array.from({ length: 4000 }, () => {
    const x = (rnd() - 0.5) * 20;
    return { x: [x], y: (rnd() < sigmoid(0.3 * x) ? 1 : 0) as 0 | 1 };
  });
  assert.ok(Math.abs(fitLogistic(s).b[0] - 0.3) < 0.03);
});

test('resolve grades, voids moved and cancelled games, and the trigger keeps rows append-only; scores use one market per game', () => {
  const db = openDb(':memory:');
  const game = db.prepare(`INSERT INTO games (game_id, season, season_type, start_utc, status, neutral_site, home_team_id, home_team, away_team_id, away_team, home_points, away_points, raw, updated_at)
    VALUES (?, 2027, 'regular', ?, ?, 0, 1, 'A', 2, 'B', ?, ?, '{}', 'x')`);
  game.run(1, '2026-12-12T01:00:00Z', 'final', 70, 60);
  game.run(2, '2026-12-14T01:00:00Z', 'scheduled', null, null);
  game.run(3, '2026-12-12T01:00:00Z', 'cancelled', null, null);
  for (const [t, g, team] of [['T1A', 1, 'A'], ['T1B', 1, 'B'], ['T2A', 2, 'A'], ['T3A', 3, 'A']] as const) db.prepare('INSERT INTO markets VALUES (?, ?, ?, NULL)').run(t, g, team);
  const ins = db.prepare(`INSERT INTO forecasts (game_id, ticker, snapshot_kind, snapshot_utc, model_version, my_prob, market_mid, vegas_prob) VALUES (?, ?, ?, ?, 'v1-blend', ?, 0.6, 0.65)`);
  ins.run(1, 'T1A', 'morning', '2026-12-11T16:00:00Z', 0.7);
  ins.run(1, 'T1B', 'morning', '2026-12-11T16:00:00Z', 0.3);
  ins.run(2, 'T2A', 'pregame', '2026-12-12T00:00:00Z', 0.5); // tip moved two days later
  ins.run(3, 'T3A', 'morning', '2026-12-11T16:00:00Z', 0.5);
  assert.deepEqual(resolve(db, new Date('2026-12-12T12:00:00Z')), { graded: 2, voided: 2, waiting: 0 });
  assert.deepEqual(db.prepare('SELECT ticker, outcome FROM forecasts WHERE outcome IS NOT NULL ORDER BY ticker').all(), [{ ticker: 'T1A', outcome: 1 }, { ticker: 'T1B', outcome: 0 }]);
  assert.throws(() => db.prepare('UPDATE forecasts SET my_prob = 0.9 WHERE ticker = ?').run('T1A'), /append-only/);
  const s = scores(db);
  assert.equal(s.length, 1);
  assert.equal(s[0].n, 1);
  assert.ok(Math.abs(s[0].model_brier - 0.09) < 1e-9);
});

test('Polymarket: events map to stored games by both teams and date; prices flip for the second team; wide markets get no mid', async () => {
  const { mapPolyEvents, parseEvent, polyPrice, polyTeam } = await import('../src/polymarket');
  const schools = ['North Carolina', 'Georgetown', 'Miami', 'Miami (OH)', 'Seattle U', 'Michigan', 'Michigan State'];
  const res = (s: string) => resolveTeam(s, schools, { Seattle: 'Seattle U' });
  assert.equal(polyTeam('North Carolina Tar Heels', res), 'North Carolina');
  assert.equal(polyTeam('Michigan State Spartans', res), 'Michigan State');
  assert.equal(polyTeam('Seattle Redhawks', res), 'Seattle U');
  assert.equal(polyTeam('Puget Sound Loggers', res), null);
  const ev = (slug: string, a: string, b: string, bid: number | null, ask: number | null) =>
    parseEvent({ slug, startTime: '2026-12-12T17:00:00Z', markets: [{ sportsMarketType: 'spreads', outcomes: '["x","y"]' }, { sportsMarketType: 'moneyline', outcomes: JSON.stringify([a, b]), bestBid: bid, bestAsk: ask, volumeNum: 10 }] })!;
  const games = [{ game_id: 1, start_utc: '2026-12-12T17:00:00Z', home_team: 'Georgetown', away_team: 'North Carolina' }, { game_id: 2, start_utc: '2026-12-20T17:00:00Z', home_team: 'Miami', away_team: 'Michigan' }];
  const { quotes, unmatched } = mapPolyEvents([ev('a', 'North Carolina Tar Heels', 'Georgetown Hoyas', 0.44, 0.45), ev('b', 'Michigan Wolverines', 'Miami Hurricanes', 0.5, 0.52), ev('c', 'Puget Sound Loggers', 'Seattle Redhawks', 0.1, 0.5)], games, res);
  assert.deepEqual([...quotes.keys()], [1]); // game 2 is eight days from its event; Puget Sound is no D-I team
  assert.deepEqual(unmatched, ['b', 'c']);
  assert.deepEqual(polyPrice(quotes.get(1), 'North Carolina'), { poly_bid: 44, poly_ask: 45, poly_mid: 0.445, poly_slug: 'a' });
  assert.deepEqual(polyPrice(quotes.get(1), 'Georgetown'), { poly_bid: 55, poly_ask: 56, poly_mid: 0.555, poly_slug: 'a' });
  assert.equal(polyPrice({ slug: 'w', first_team: 'A', bid: 0.1, ask: 0.5, volume: null }, 'A').poly_mid, null);
  assert.equal(polyPrice(undefined, 'A').poly_mid, null);
  assert.equal(parseEvent({ slug: 'x', startTime: '2026-12-12T17:00:00Z', markets: [] }), null);
});
