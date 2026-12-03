import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentWeek, isoWeekLabel, seasonFor } from '../src/season';
import { pickLine } from '../src/sources/cfbd';
import { buildReport } from '../src/jobs/report';
import { game } from './helpers';

test('seasonFor', () => {
  assert.equal(seasonFor(new Date('2026-10-23T00:00:00Z')), 2026);
  assert.equal(seasonFor(new Date('2026-01-15T00:00:00Z')), 2025);
  assert.equal(seasonFor(new Date('2026-06-01T00:00:00Z')), 2026);
});

test('currentWeek picks the earliest week with an upcoming game', () => {
  const games = [
    game({ game_id: 1, week: 8, kickoff_utc: '2025-10-18T19:00:00Z' }),
    game({ game_id: 2, week: 9, kickoff_utc: '2025-10-25T19:00:00Z' }),
    game({ game_id: 3, week: 10, kickoff_utc: '2025-11-01T19:00:00Z' }),
  ];
  assert.equal(currentWeek(games, new Date('2025-10-21T12:00:00Z')), 9);
  assert.equal(currentWeek(games, new Date('2025-10-25T20:00:00Z')), 10);
  assert.equal(currentWeek(games, new Date('2025-12-01T00:00:00Z')), 10);
  assert.equal(currentWeek([], new Date()), null);
});

test('isoWeekLabel', () => {
  assert.equal(isoWeekLabel(new Date('2026-10-26T12:00:00Z')), '2026-44');
  assert.equal(isoWeekLabel(new Date('2027-01-01T12:00:00Z')), '2026-53');
});

test('pickLine follows provider priority then falls back', () => {
  const lines = [
    { provider: 'DraftKings', spread: -3.5 },
    { provider: 'consensus', spread: null },
    { provider: 'Bovada', spread: -4 },
  ];
  assert.equal(pickLine(lines, ['consensus', 'Bovada', 'DraftKings'])!.provider, 'Bovada');
  assert.equal(pickLine(lines, ['nobody'])!.provider, 'DraftKings');
  assert.equal(pickLine([{ provider: 'x', spread: null }], ['x']), null);
});

test('buildReport renders sections and a 3-line summary', () => {
  const cfg = { edge_min: 0.05, taker_fee_rate: 0.07, calibration_bins: 10, news_gap_min: 0.1 };
  const empty = buildReport([], cfg, new Date('2026-10-26T12:00:00Z'));
  assert.ok(empty.includes('No resolved forecasts yet'));
  const md = buildReport(
    [
      { game_id: 1, ticker: 'A', snapshot_kind: 'tuesday', model_version: 'v1-blend', my_prob: 0.7, market_mid: 0.6, vegas_prob: 0.62, yes_bid: 58, yes_ask: 62, outcome: 1 },
      { game_id: 1, ticker: 'A', snapshot_kind: 'pregame', model_version: 'v1-blend', my_prob: 0.72, market_mid: 0.66, vegas_prob: 0.65, yes_bid: 64, yes_ask: 68, outcome: 1 },
    ],
    cfg,
    new Date('2026-10-26T12:00:00Z'),
  );
  assert.ok(md.startsWith('# cfb-forecast-log report 2026-44'));
  for (const h of ['### Brier / log loss', '### Calibration (tuesday)', '### Hypothetical P&L', '### Edge decay', '## Summary']) assert.ok(md.includes(h), h);
  assert.equal((md.split('## Summary')[1].match(/^- /gm) ?? []).length, 3);
});

test('buildReport leads with the focus models and summarizes only them', () => {
  const cfg = { edge_min: 0.05, taker_fee_rate: 0.07, calibration_bins: 10, news_gap_min: 0.1 };
  const row = (model_version: string, my_prob: number) => ({ game_id: 1, ticker: 'A', snapshot_kind: 'pregame', model_version, my_prob, market_mid: 0.6, vegas_prob: 0.62, yes_bid: 58, yes_ask: 62, outcome: 1 as const });
  const md = buildReport([row('v2-qb', 0.7), row('v1-blend', 0.7), row('v4-avail', 0.7), row('v3-anchor', 0.61), row('v5-fused', 0.64), row('v5.1-fused', 0.63), row('v5.3-fused', 0.62)], cfg, new Date('2026-11-16T12:00:00Z'));
  const heads = [...md.matchAll(/^## (Model \S+|Also logged)/gm)].map((m) => m[1]);
  assert.deepEqual(heads, ['Model v5.3-fused', 'Model v3-anchor', 'Model v1-blend', 'Also logged', 'Model v2-qb', 'Model v4-avail', 'Model v5-fused', 'Model v5.1-fused']);
  assert.match(md, /## Model v5.3-fused \(main model\)/);
  const summary = md.split('## Summary')[1];
  assert.ok(!/v2-qb:|v4-avail:|v5-fused:|v5.1-fused:/.test(summary), 'non-focus models are not summarized');
  assert.match(summary, /Also logged, not read: v2-qb, v4-avail, v5-fused, v5.1-fused/);
  // Before any focus model has graded rows, everything is summarized as before.
  const only = buildReport([row('v2-qb', 0.7)], cfg, new Date('2026-11-16T12:00:00Z'));
  assert.match(only.split('## Summary')[1], /v2-qb:/);
  assert.ok(!only.includes('Also logged'));
});

test('currentWeek ignores lower-division games and long-postponed replays', () => {
  const games = [
    game({ game_id: 1, week: 10, kickoff_utc: '2026-11-07T19:00:00Z' }),
    game({ game_id: 2, week: 10, kickoff_utc: '2026-11-08T04:30:00Z' }), // late Saturday FBS kickoff
    game({ game_id: 3, week: 11, kickoff_utc: '2026-11-08T04:00:00Z', fbs: false }), // lower division, numbered a week ahead
    game({ game_id: 4, week: 3, kickoff_utc: '2026-11-10T00:00:00Z', fbs: false }),
    game({ game_id: 5, week: 11, kickoff_utc: '2026-11-11T00:00:00Z' }),
    game({ game_id: 6, week: 3, kickoff_utc: '2026-12-05T19:00:00Z' }), // replay of a postponed week 3 game
  ];
  assert.equal(currentWeek(games, new Date('2026-11-08T03:30:00Z')), 10);
  assert.equal(currentWeek(games, new Date('2026-11-08T05:00:00Z')), 11);
  assert.equal(currentWeek(games, new Date('2026-11-12T00:00:00Z')), 11); // not dragged back to week 3
});

test('a line the books have flipped is settled by the Kalshi favorite', async () => {
  const { isFlippedLine, resolveFlippedLine } = await import('../src/sources/cfbd');
  // 2026-12-03 Big Ten title game, CFBD home = Indiana: Bovada still had UCLA-at-home +14.
  const books = [{ provider: 'Bovada', spread: 14 }, { provider: 'DraftKings', spread: -14 }];
  assert.equal(isFlippedLine(books), true);
  assert.equal(resolveFlippedLine(books, ['consensus', 'Bovada', 'DraftKings'], 0.855), -14);
  assert.equal(resolveFlippedLine(books, ['consensus', 'Bovada', 'DraftKings'], 0.145), 14);
  assert.equal(resolveFlippedLine(books, ['Bovada'], null), null); // no market: no line
  // An honest pick'em disagreement is not a flip.
  assert.equal(isFlippedLine([{ provider: 'a', spread: -1.5 }, { provider: 'b', spread: 1 }]), false);
  assert.equal(isFlippedLine([{ provider: 'a', spread: -8 }, { provider: 'b', spread: -8.5 }]), false);
});
