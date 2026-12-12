import assert from 'node:assert/strict';
import { test } from 'node:test';
import { board, cbbApi, game, results } from '../src/app/view';
import { openDb } from '../src/db';

test('basketball screen views: board is home perspective and prefers pregame; results score one market per game', () => {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO games (game_id, season, season_type, start_utc, status, neutral_site, home_team_id, home_team, away_team_id, away_team, home_points, away_points, raw, updated_at)
    VALUES (1, 2027, 'regular', '2026-12-13T01:00:00Z', 'final', 0, 1, 'A', 2, 'B', 70, 60, '{}', 'x')`).run();
  db.prepare('INSERT INTO markets VALUES (?, 1, ?, NULL)').run('T-A', 'A');
  db.prepare('INSERT INTO markets VALUES (?, 1, ?, NULL)').run('T-B', 'B');
  const ins = db.prepare(`INSERT INTO forecasts (game_id, ticker, snapshot_kind, snapshot_utc, model_version, my_prob, market_mid, vegas_prob, vegas_spread, outcome) VALUES (1, ?, ?, ?, ?, ?, ?, ?, -4.5, ?)`);
  for (const [kind, at, pa] of [['morning', '2026-12-12T16:00:00Z', 0.6], ['pregame', '2026-12-13T00:00:00Z', 0.7]] as const) {
    ins.run('T-A', kind, at, 'v2-anchor', pa, 0.64, 0.66, 1);
    ins.run('T-B', kind, at, 'v2-anchor', 1 - pa, 0.36, 0.34, 0);
    ins.run('T-A', kind, at, 'v1-blend', 0.55, 0.64, 0.66, 1);
  }
  const b = board(db, '2026-12-12'); // a 7 pm Central tip belongs to Dec 12
  assert.equal(b.games.length, 1);
  assert.deepEqual([b.games[0].kind, b.games[0].model, b.games[0].ratings, b.games[0].kalshi], ['pregame', 0.7, 0.55, 0.64]);
  assert.equal(board(db, '2026-12-13').games.length, 0);
  assert.equal(game(db, 1)!.snapshots.length, 4);
  const r = results(db);
  const m = r.overall.find((x: { kind: string; model: string }) => x.kind === 'morning' && x.model === 'v2-anchor');
  assert.equal(m.n, 1);
  assert.ok(Math.abs(m.mb - 0.16) < 1e-9);
  assert.equal(cbbApi(db, 'nope', new URLSearchParams()), undefined);
  assert.equal(cbbApi(db, 'game', new URLSearchParams('id=99')), null);
});
