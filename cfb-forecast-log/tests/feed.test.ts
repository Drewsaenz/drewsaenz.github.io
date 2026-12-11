import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb, upsertGames, upsertMarkets, upsertRatings } from '../src/db';
import { buildFeed, type Table } from '../src/feed';
import { game } from './helpers';

function seed() {
  const db = openDb(':memory:');
  upsertGames(db, [
    game({ game_id: 1, season: 2026, week: 9, kickoff_utc: '2026-10-31T16:00:00Z', home_team: 'Texas', away_team: 'Vanderbilt', home_points: 30, away_points: 20, completed: 1 }),
    game({ game_id: 2, season: 2026, week: 9, kickoff_utc: '2026-10-31T20:00:00Z', home_team: 'LSU', away_team: 'Alabama' }),
  ]);
  upsertMarkets(db, [
    { ticker: 'TEX', game_id: 1, yes_team: 'Texas', close_utc: null },
    { ticker: 'VAN', game_id: 1, yes_team: 'Vanderbilt', close_utc: null },
    { ticker: 'LSU', game_id: 2, yes_team: 'LSU', close_utc: null },
  ]);
  upsertRatings(db, [{ season: 2026, week: 9, source: 'fei', team: 'Texas', rating: 0.123456, extra: null, fetched_at: '2026-10-27T11:00:00Z' }]);
  const ins = db.prepare(
    `INSERT INTO forecasts (game_id, ticker, snapshot_kind, snapshot_utc, model_version, my_prob, yes_bid, yes_ask, market_mid, vegas_spread, vegas_prob, outcome) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  ins.run(1, 'TEX', 'tuesday', '2026-10-27T12:00:00Z', 'v1-blend', 0.612345678, 55, 57, 0.56, -3.5, 0.6, 1);
  ins.run(1, 'VAN', 'tuesday', '2026-10-27T12:00:00Z', 'v1-blend', 0.387654322, 43, 45, 0.44, -3.5, 0.4, 0);
  ins.run(1, 'TEX', 'manual', '2026-10-28T12:00:00Z', 'v1-blend', 0.7, 55, 57, 0.56, -3.5, 0.6, null);
  ins.run(2, 'LSU', 'tuesday', '2026-10-27T12:00:00Z', 'v1-blend', 0.5, 49, 51, 0.5, 1, 0.47, null);
  db.prepare(`INSERT INTO news_facts (source_url, source_channel, as_of, team_raw, team, player, status, extracted_at, model, detail) VALUES ('u', 'Show', '2026-10-29T00:00:00Z', 'Texas', 'Texas', 'A Player', 'out', 'x', 'm', 'Out this week')`).run();
  return db;
}

const col = (t: Table, name: string) => t.rows.map((r) => r[t.columns.indexOf(name)]);

test('public feed: scheduled rows only, rounded, no facts or ratings anywhere', () => {
  const feed = buildFeed(seed(), { now: new Date('2026-11-01T00:00:00Z') });
  assert.deepEqual(Object.keys(feed).sort(), ['forecasts.json', 'games.json', 'index.json', 'results.json', 'spreads.json']);
  const f = feed['forecasts.json'] as Table;
  assert.equal(f.rows.length, 3);
  assert.ok(!col(f, 'snapshot_kind').includes('manual'));
  assert.equal(col(f, 'my_prob')[0], 0.6123);
  assert.deepEqual(col(f, 'yes_team'), ['Texas', 'Vanderbilt', 'LSU']);
  assert.equal((feed['games.json'] as Table).rows.length, 2);
  const text = JSON.stringify(feed);
  assert.doesNotMatch(text, /0\.123456|Out this week|A Player|"fei"/);
});

test('results: one market per game, model vs Kalshi vs Vegas', () => {
  const res = buildFeed(seed())['results.json'] as { model_version: string; week: number | 'all'; n: number; brier: { model: number; kalshi: number; vegas: number } }[];
  const all = res.find((r) => r.model_version === 'v1-blend' && r.week === 'all')!;
  assert.equal(all.n, 1);
  assert.equal(all.brier.model, Math.round((1 - 0.612345678) ** 2 * 1e4) / 1e4);
  assert.equal(all.brier.kalshi, Math.round(0.44 ** 2 * 1e4) / 1e4);
});

test('private feed adds facts', () => {
  const feed = buildFeed(seed(), { includePrivate: true, now: new Date('2026-11-01T00:00:00Z') });
  const facts = feed['facts.json'] as Table;
  assert.deepEqual(col(facts, 'player'), ['A Player']);
  assert.deepEqual(col(facts, 'detail'), ['Out this week']);
});
