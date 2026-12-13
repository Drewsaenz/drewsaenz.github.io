import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildHistory, buildResults, buildVersus, niceTicks, renderResults, type ResultRow } from '../src/results';
import { hypotheticalPnl } from '../src/score';

const cfg = { edge_min: 0.05, taker_fee_rate: 0.07, calibration_bins: 10, news_gap_min: 0.1 };
const row = (p: Partial<ResultRow>): ResultRow => ({
  game_id: 1, ticker: 'T', snapshot_kind: 'tuesday', model_version: 'v1-blend', my_prob: 0.6, market_mid: 0.5, vegas_prob: 0.5,
  yes_bid: 48, yes_ask: 52, outcome: 1, season: 2026, week: 9, kickoff_utc: '2026-10-31T16:00:00Z', yes_team: 'Texas', ...p,
});

test('niceTicks spans the range with round steps', () => {
  assert.deepEqual(niceTicks(0.16, 0.18), [0.16, 0.165, 0.17, 0.175, 0.18]);
  const t = niceTicks(-0.73, 8.84);
  assert.ok(t[0] <= -0.73 && t[t.length - 1] >= 8.84);
  assert.ok(niceTicks(0.2, 0.2).length >= 2);
});

test('buildResults: weeks in order, cumulative P&L matches the report totals', () => {
  const rows = [
    row({ game_id: 1, ticker: 'A', week: 10, kickoff_utc: '2026-11-07T16:00:00Z', my_prob: 0.7, outcome: 0 }),
    row({ game_id: 2, ticker: 'B', week: 9, my_prob: 0.7, outcome: 1 }),
    row({ game_id: 3, ticker: 'C', week: 9, my_prob: 0.52, outcome: 1 }), // below edge filter
    row({ game_id: 4, ticker: 'D', week: 9, my_prob: 0.3, outcome: 0, yes_team: 'Ohio State' }), // NO side, wins
  ];
  rows.sort((a, b) => a.kickoff_utc.localeCompare(b.kickoff_utc));
  const r = buildResults('v1-blend', rows, cfg);
  assert.deepEqual(r.weeks.map((w) => w.label), ['Wk 9', 'Wk 10']);
  assert.equal(r.trades.length, 3);
  const pnl = hypotheticalPnl(rows, cfg);
  assert.ok(Math.abs(r.trades[r.trades.length - 1].taker - pnl.taker.pnl) < 1e-9);
  assert.ok(Math.abs(r.trades[r.trades.length - 1].maker - pnl.maker.pnl) < 1e-9);
  assert.ok(r.trades.some((t) => t.label.includes('not Ohio State · won')));
});

test('renderResults draws three charts with table views and escapes names', () => {
  const html = renderResults(buildResults('v1-blend', [row({ yes_team: 'Texas A&M' }), row({ game_id: 2, ticker: 'B', my_prob: 0.2, outcome: 1 })], cfg));
  assert.equal((html.match(/<svg /g) ?? []).length, 3);
  assert.equal((html.match(/<details>/g) ?? []).length, 2); // the calibration table is shown beside its chart
  assert.match(html, /Texas A&amp;M/);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('renderResults handles a week with no qualifying trades', () => {
  const html = renderResults(buildResults('v1-blend', [row({ my_prob: 0.5 })], cfg));
  assert.match(html, /No trades cleared the edge filter yet/);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('history: every model on one axis, markets from all games, later models start when added', () => {
  const rows = [
    row({ game_id: 1, week: 9, model_version: 'v1-blend', my_prob: 0.6, market_mid: 0.5 }),
    row({ game_id: 2, week: 10, ticker: 'B', model_version: 'v1-blend', my_prob: 0.7, outcome: 0 }),
    row({ game_id: 2, week: 10, ticker: 'B', model_version: 'v3-anchor', my_prob: 0.5, outcome: 0 }),
  ];
  const h = buildHistory(rows, ['v3-anchor', 'v1-blend']);
  assert.deepEqual(h.weeks.map((w) => w.label), ['Wk 9', 'Wk 10']);
  assert.equal(h.weeks[0].models['v3-anchor'], null);
  assert.equal(h.weeks[1].models['v3-anchor'], 0.25);
  assert.ok(Math.abs(h.weeks[0].models['v1-blend']! - 0.16) < 1e-12);
  assert.equal(h.weeks[1].n, 1); // one game, two models
  assert.equal(h.weeks[0].kalshi, 0.25);
  const html = renderResults({ ...buildResults('v1-blend', rows.filter((r) => r.model_version === 'v1-blend'), cfg), history: { ...h, focus: ['v3-anchor'] } });
  assert.match(html, /v3 \(from Wk 10\)/);
  assert.match(html, /class="lg faint" data-k="v1"/); // older model: faded, toggleable
  assert.match(html, /class="lg strong" data-k="Kalshi"/);
  assert.match(html, /<g class="ser" data-k="v3">/);
  assert.match(html, /<th>v3<\/th><th>v1<\/th><th>Kalshi<\/th>/);
});

test('versus: each model against Kalshi on its own games, main model first, Vegas before older models', () => {
  const rows = [
    row({ game_id: 1, week: 9, model_version: 'v1-blend', my_prob: 0.6, market_mid: 0.5, vegas_prob: 0.7, outcome: 1 }),
    row({ game_id: 2, week: 10, ticker: 'B', model_version: 'v1-blend', my_prob: 0.7, market_mid: 0.5, vegas_prob: 0.4, outcome: 0 }),
    row({ game_id: 2, week: 10, ticker: 'B', model_version: 'v3-anchor', my_prob: 0.4, market_mid: 0.5, vegas_prob: 0.4, outcome: 0 }),
    row({ game_id: 3, week: 10, ticker: 'C', model_version: 'v3-anchor', my_prob: 0.4, market_mid: null, outcome: 0 }),
  ];
  const vs = buildVersus(rows, ['v3-anchor', 'v1-blend'], 'v3-anchor', ['v3-anchor']);
  assert.deepEqual(vs.map((v) => [v.name, v.kind, v.n, v.from]), [['v3-anchor', 'main', 1, 'Wk 10'], ['Vegas line', 'vegas', 2, 'Wk 9'], ['v1-blend', 'other', 2, 'Wk 9']]);
  assert.ok(Math.abs(vs[0].gap - (0.25 - 0.16)) < 1e-12); // Kalshi 0.25, model 0.16: ahead
  assert.ok(Math.abs(vs[2].gap - ((0.25 - 0.16) + (0.25 - 0.49)) / 2) < 1e-12);
  assert.ok(vs[2].lo < vs[2].gap && vs[2].hi > vs[2].gap);
  const html = renderResults({ ...buildResults('v3-anchor', rows.filter((r) => r.model_version === 'v3-anchor'), cfg), versus: vs });
  assert.match(html, /Each forecaster against Kalshi/);
  assert.match(html, /Show 1 older model</);
  assert.doesNotMatch(html, /NaN|undefined/);
});
