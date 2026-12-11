import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { mapMarketsToGames, tickerDate, type KalshiMarket } from '../src/sources/kalshi';
import { game } from './helpers';

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'kalshi-markets.json'), 'utf8')) as { markets: KalshiMarket[] };
const aliases = { 'Miami (FL)': 'Miami' };

test('tickerDate parses YYMMMDD after the series segment', () => {
  assert.equal(tickerDate('KXNCAAFGAME-25OCT25TEXOU-TEX')!.toISOString().slice(0, 10), '2025-10-25');
  assert.equal(tickerDate('KXNCAAFGAME-26JAN01ABC-A')!.toISOString().slice(0, 10), '2026-01-01');
  assert.equal(tickerDate('NODATE'), null);
});

test('mapMarketsToGames maps by yes team + date and applies aliases', () => {
  const games = [
    game({ game_id: 1, home_team: 'Oklahoma', away_team: 'Texas', kickoff_utc: '2025-10-25T19:30:00Z' }),
    game({ game_id: 2, home_team: 'SMU', away_team: 'Miami', kickoff_utc: '2025-10-26T00:00:00Z' }),
    game({ game_id: 3, home_team: 'Texas', away_team: 'Vanderbilt', kickoff_utc: '2025-11-01T19:30:00Z', week: 10 }),
  ];
  const mapped = mapMarketsToGames(fixture.markets, games, aliases);
  assert.equal(mapped.length, 3);
  assert.equal(mapped[0].game.game_id, 1);
  assert.equal(mapped[0].yes_team, 'Texas');
  assert.equal(mapped[0].yes_bid, 44);
  assert.equal(mapped[1].yes_team, 'Oklahoma');
  assert.equal(mapped[2].game.game_id, 2);
  assert.equal(mapped[2].yes_team, 'Miami');
  assert.equal(mapped[2].close_utc, '2025-10-26T02:00:00.000Z');
});

test('mapMarketsToGames fails loud on an unmapped market instead of guessing', () => {
  const games = [game({ game_id: 1, home_team: 'Oklahoma', away_team: 'Texas', kickoff_utc: '2025-10-25T19:30:00Z' })];
  assert.throws(() => mapMarketsToGames(fixture.markets, games, {}), /Miami \(FL\).*matched 0.*kalshi.*alias/s);
});

test('v1 has no code path that could place an order', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'sources', 'kalshi.ts'), 'utf8');
  for (const forbidden of ['/orders', '/portfolio', 'Authorization', 'KALSHI-ACCESS', 'method: \'POST\'', 'method: "POST"']) {
    assert.ok(!src.includes(forbidden), `kalshi.ts must not contain ${forbidden}`);
  }
  const http = fs.readFileSync(path.join(__dirname, '..', 'src', 'util', 'http.ts'), 'utf8');
  assert.ok(!/method:\s*['"](POST|PUT|DELETE|PATCH)['"]/.test(http));
  assert.ok(/method:\s*'GET'/.test(http));
});

test('priceCents prefers integer cents, falls back to dollar strings, null when unquoted', () => {
  const { priceCents } = require('../src/sources/kalshi');
  assert.equal(priceCents(44, '0.4400'), 44);
  assert.equal(priceCents(0, '0.4400'), 44);
  assert.equal(priceCents(undefined, '0.47'), 47);
  assert.equal(priceCents(null, 0.56), 56);
  assert.equal(priceCents(0, '0'), null);
  assert.equal(priceCents(undefined, undefined), null);
});

test('mapMarketsToGames reads dollar price fields when cent fields are absent', () => {
  const games = [game({ game_id: 1, home_team: 'Oklahoma', away_team: 'Texas', kickoff_utc: '2025-10-25T19:30:00Z' })];
  const m = { ...fixture.markets[0], yes_bid: undefined, yes_ask: undefined, yes_bid_dollars: '0.4400', yes_ask_dollars: '0.4700' } as unknown as KalshiMarket;
  const [mapped] = mapMarketsToGames([m], games, {});
  assert.equal(mapped.yes_bid, 44);
  assert.equal(mapped.yes_ask, 47);
});

test('mapMarketsToGames skips a market dated after the last scheduled game, with a warning', () => {
  const games = [game({ game_id: 1, home_team: 'Oklahoma', away_team: 'Texas', kickoff_utc: '2025-10-25T19:30:00Z' })];
  const bowl = { ...fixture.markets[0], ticker: 'KXNCAAFGAME-25DEC27TEXOU-TEX' } as KalshiMarket;
  const warnings: string[] = [];
  const mapped = mapMarketsToGames([fixture.markets[0], bowl], games, {}, (w) => warnings.push(w));
  assert.equal(mapped.length, 1);
  assert.match(warnings[0], /skipped 1 market.*25DEC27/);
  // A market inside the schedule's range that matches nothing still fails loud.
  const early = { ...fixture.markets[0], ticker: 'KXNCAAFGAME-25OCT11TEXOU-TEX' } as KalshiMarket;
  assert.throws(() => mapMarketsToGames([early], games, {}), /matched 0/);
});

test('mapMarketsToGames skips a later-week market CFBD has not scheduled yet, but not a bad name or one inside the week', () => {
  // Week 13 ends Oct 25; Army-Navy-style game later in December keeps the schedule's last game far out.
  const games = [
    game({ game_id: 1, week: 13, home_team: 'Oklahoma', away_team: 'Texas', kickoff_utc: '2025-10-25T19:30:00Z' }),
    game({ game_id: 2, week: 15, home_team: 'Navy', away_team: 'Army', kickoff_utc: '2025-12-13T20:00:00Z' }),
  ];
  const weekEnd = Date.parse('2025-10-25T19:30:00Z');
  const title = { ...fixture.markets[0], ticker: 'KXNCAAFGAME-25DEC05TEXUGA-TEX' } as KalshiMarket;
  const warnings: string[] = [];
  assert.throws(() => mapMarketsToGames([fixture.markets[0], title], games, {}), /matched 0/); // without the week bound it fails, as before
  const mapped = mapMarketsToGames([fixture.markets[0], title], games, {}, (w) => warnings.push(w), weekEnd);
  assert.equal(mapped.length, 1);
  assert.match(warnings[0], /skipped 1 market.*25DEC05/);
  const badName = { ...title, yes_sub_title: 'Nowhere State' } as KalshiMarket;
  assert.throws(() => mapMarketsToGames([badName], games, {}, () => {}, weekEnd), /not a CFBD team name/);
  const inWeek = { ...fixture.markets[0], ticker: 'KXNCAAFGAME-25OCT24TEXOU-TEX' } as KalshiMarket;
  assert.throws(() => mapMarketsToGames([inWeek], [game({ game_id: 1, week: 13, home_team: 'Oklahoma', away_team: 'Baylor', kickoff_utc: '2025-10-25T19:30:00Z' }), games[1]], {}, () => {}, weekEnd), /matched 0/);
});

test('mapMarketsToGames skips a game CFBD does not carry inside the week, but not one that is a day or two off', () => {
  // Army-Navy week: the Celebration Bowl is on Kalshi, not in CFBD's regular-season schedule.
  const games = [
    game({ game_id: 1, week: 14, home_team: 'Oklahoma', away_team: 'Texas', kickoff_utc: '2025-12-06T19:30:00Z' }),
    game({ game_id: 2, week: 15, home_team: 'Navy', away_team: 'Army', kickoff_utc: '2025-12-13T20:00:00Z' }),
  ];
  const weekEnd = Date.parse('2025-12-13T20:00:00Z');
  const armyNavy = { ...fixture.markets[0], ticker: 'KXNCAAFGAME-25DEC13ARMYNAVY-ARMY', yes_sub_title: 'Army' } as KalshiMarket;
  const bowl = { ...fixture.markets[0], ticker: 'KXNCAAFGAME-25DEC13TEXOU-TEX' } as KalshiMarket; // Texas last played Dec 6
  const warnings: string[] = [];
  const mapped = mapMarketsToGames([armyNavy, bowl], games, {}, (w) => warnings.push(w), weekEnd);
  assert.deepEqual(mapped.map((m) => m.ticker), [armyNavy.ticker]);
  assert.match(warnings[0], /no CFBD game within 4 days.*25DEC13TEXOU/);
  // Two days off a real game is a mapping problem, not a missing game.
  const off = { ...fixture.markets[0], ticker: 'KXNCAAFGAME-25DEC11ARMYNAVY-ARMY', yes_sub_title: 'Army' } as KalshiMarket;
  assert.throws(() => mapMarketsToGames([off], games, {}, () => {}, weekEnd), /matched 0/);
});
