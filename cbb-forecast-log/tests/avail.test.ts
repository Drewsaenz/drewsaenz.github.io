import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type FactRow, type TeamAvail, type TeamBox, edgePoints, layerStatuses, loadAvail, predictV3, predictV4, regulars } from '../src/model/avail';
import type { Model } from '../src/model/v1';

const cfg = loadAvail();
const box = (i: number, mins: Record<number, number>): TeamBox => ({ game_id: i, start_utc: `2026-12-0${i}T00:00:00Z`, players: new Map(Object.entries(mins).map(([id, m]) => [Number(id), { name: `P${id}`, minutes: m }])) });

test('regulars: 3 of last 5 at 15+ mpg; a long absence drops out; share of a 40-minute player is 1', () => {
  // Player 1 plays 40 every game; 2 plays 20 but sat the last 3; 3 plays 15 in 3 of 5; filler fills to 200.
  const bs = [1, 2, 3, 4, 5].map((i) => box(i, { 1: 40, 2: i <= 2 ? 20 : 0, 3: i % 2 ? 15 : 0, 9: 200 - 40 - (i <= 2 ? 20 : 0) - (i % 2 ? 15 : 0) }));
  const r = regulars(bs, cfg.regular)!;
  const p1 = r.find((x) => x.athlete_id === 1)!;
  assert.ok(Math.abs(p1.share - 1) < 1e-9);
  assert.equal(r.some((x) => x.athlete_id === 2), false);
  assert.equal(r.find((x) => x.athlete_id === 3)?.played_last, true);
  assert.equal(regulars(bs.slice(0, 3), cfg.regular), null);
});

let id = 0;
const f = (athlete_id: number, status: string, as_of: string, channel: string, extra: Partial<FactRow> = {}): FactRow => ({ id: ++id, athlete_id, player: 'x', status, scope: 'game', game_ref: 'upcoming', confidence: 0.7, as_of, source_channel: channel, source_url: 'https://a.test', model: 'claude-haiku-5-5', ...extra });
const at = '2026-12-12T16:00:00Z';
const prevTip = '2026-12-09T01:00:00Z';
const layer = (facts: FactRow[], lastPlayed = new Map<number, string | null>()) => layerStatuses(facts, { prevTip, atIso: at, cfg: cfg.sources, lastPlayed });

test('outlets: one outlet is not enough, two are, RotoWire alone is; majority picks the status', () => {
  assert.equal(layer([f(1, 'out', '2026-12-11T00:00:00Z', 'A'), f(1, 'out', '2026-12-11T05:00:00Z', 'A')]).get(1), undefined);
  assert.equal(layer([f(1, 'out', '2026-12-11T00:00:00Z', 'A'), f(1, 'out', '2026-12-11T05:00:00Z', 'B')]).get(1)?.status, 'out');
  assert.equal(layer([f(1, 'questionable', '2026-12-11T00:00:00Z', 'RotoWire College Basketball')]).get(1)?.status, 'questionable');
  // 1 out, 1 questionable, 2 available: "at least questionable" has 2 of 4 votes, not more than half.
  const mix = [f(1, 'out', '2026-12-11T00:00:00Z', 'A'), f(1, 'questionable', '2026-12-11T00:00:00Z', 'B'), f(1, 'available', '2026-12-11T00:00:00Z', 'C'), f(1, 'available', '2026-12-11T00:00:00Z', 'D')];
  assert.equal(layer(mix).get(1)?.status, 'available');
  // Each outlet's latest word counts once: A took it back.
  assert.equal(layer([f(1, 'out', '2026-12-10T00:00:00Z', 'A'), f(1, 'available', '2026-12-11T00:00:00Z', 'A'), f(1, 'out', '2026-12-11T00:00:00Z', 'B')]).get(1)?.status, 'available');
});

test('timing: recaps, news before or just after the previous tip, low confidence and news he has since played through are dropped', () => {
  const two = (as_of: string, extra: Partial<FactRow> = {}) => [f(1, 'out', as_of, 'A', extra), f(1, 'out', as_of, 'B', extra)];
  assert.equal(layer(two('2026-12-11T00:00:00Z', { game_ref: 'previous' })).get(1), undefined);
  assert.equal(layer(two('2026-12-08T00:00:00Z')).get(1), undefined);
  assert.equal(layer(two('2026-12-09T02:00:00Z')).get(1), undefined); // within 3 h of the previous tip
  assert.equal(layer(two('2026-12-11T00:00:00Z', { confidence: 0.4 })).get(1), undefined);
  assert.equal(layer(two('2026-11-20T00:00:00Z', { scope: 'season', game_ref: 'season' })).get(1)?.status, 'out');
  assert.equal(layer(two('2026-11-20T00:00:00Z', { scope: 'season', game_ref: 'season' }), new Map([[1, '2026-12-09T01:00:00Z']])).get(1), undefined);
});

test('an official report is the truth up to its time; later news cannot lower an Out', () => {
  const rep = f(1, 'out', '2026-12-11T00:00:00Z', 'SEC', { model: 'availability-report', confidence: 1 });
  assert.equal(layer([rep, f(1, 'available', '2026-12-11T05:00:00Z', 'A'), f(1, 'available', '2026-12-11T05:00:00Z', 'B')]).get(1)?.status, 'out');
  const q = { ...rep, status: 'questionable' };
  assert.equal(layer([q, f(1, 'out', '2026-12-11T05:00:00Z', 'A'), f(1, 'out', '2026-12-11T05:00:00Z', 'B')]).get(1)?.status, 'out');
});

const model: Model = {
  model_version: 'v1-blend', anchor_version: 'v2-anchor', fitted_at: 'x', clamp: [0.02, 0.98],
  elo: { b_diff: 0.0044, b_home: 0.6, n: 1, seasons: 'x', log_loss: 0 }, net: { b_diff: 0.09, b_home: 0.7, n: 1, seasons: 'x', log_loss: 0 },
  vegas_sd: 10.95, anchor: { a_vegas: 0.87, b_model: 0.18, n: 1, seasons: 'x' },
};
const ta = (lost: number, fresh: number): TeamAvail => ({ team_id: 0, lost, fresh, items: [], regulars: 8 });

test('v3 and v4: mirror markets sum to 1, the side that lost players drops, caps hold, pregame fades v4', () => {
  const a = ta(0.8, 0.8);
  const b = ta(0, 0);
  for (const pv of [0.62, null]) {
    const x = predictV4(model, cfg, 0.6, pv, a, b, 'morning');
    const y = predictV4(model, cfg, 0.4, pv === null ? null : 1 - pv, b, a, 'morning');
    assert.ok(Math.abs(x + y - 1) < 1e-12);
  }
  assert.ok(Math.abs(predictV3(model, cfg, 0.6, a, b) + predictV3(model, cfg, 0.4, b, a) - 1) < 1e-12);
  assert.ok(predictV3(model, cfg, 0.6, a, b) < 0.6);
  assert.equal(predictV3(model, cfg, 0.6, b, b), 0.6);
  assert.equal(edgePoints(1.1, 6, 0, 20), 6);
  const morning = predictV4(model, cfg, 0.6, 0.62, b, a, 'morning');
  const pregame = predictV4(model, cfg, 0.6, 0.62, b, a, 'pregame');
  const none = predictV4(model, cfg, 0.6, 0.62, b, b, 'morning');
  assert.ok(morning > pregame && pregame > none);
});
