import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gamesWithKind, openDb, ratingsFetchedAt, upsertGames, upsertMarkets, upsertRatings } from '../src/db';
import { chicago, inWindow, isScheduledKind, lastLocal, ratingsAge } from '../src/schedule';
import { game } from './helpers';

const at = (iso: string) => new Date(iso);

test('chicago wall clock follows the clock change', () => {
  assert.deepEqual(chicago(at('2026-12-08T13:00:00Z')), { dow: 2, minutes: 7 * 60 }); // CST
  assert.deepEqual(chicago(at('2026-10-27T12:00:00Z')), { dow: 2, minutes: 7 * 60 }); // CDT
  assert.deepEqual(chicago(at('2026-12-12T01:40:30Z')), { dow: 5, minutes: 19 * 60 + 40.5 }); // Friday evening is Saturday UTC
});

test('scheduled kinds are in their window only at their scheduled times', () => {
  // Every scheduled run this season that cron started.
  for (const iso of ['2026-11-03T13:00:01Z', '2026-11-10T13:00:02Z', '2026-11-24T13:00:01Z', '2026-12-08T13:00:01Z']) assert.equal(inWindow('tuesday', at(iso)), true, iso);
  for (const iso of ['2026-11-12T01:40:01Z', '2026-11-19T01:40:01Z', '2026-12-03T01:40:01Z', '2026-12-10T03:40:00Z']) assert.equal(inWindow('report', at(iso)), true, iso);
  for (const iso of ['2026-11-28T01:40:01Z', '2026-12-05T01:40:02Z']) assert.equal(inWindow('friday', at(iso)), true, iso);
  // The two hand runs the audit found: week 9 at 1:34 PM CDT, week 12 at 1:48 PM CST.
  assert.equal(inWindow('tuesday', at('2026-10-27T18:34:53Z')), false);
  assert.equal(inWindow('tuesday', at('2026-11-17T19:48:13Z')), false);
  // Edges: 07:00 opens, 13:00 is closed; the right hour on the wrong day is closed.
  assert.equal(inWindow('tuesday', at('2026-12-08T12:59:59Z')), false);
  assert.equal(inWindow('tuesday', at('2026-12-08T18:59:59Z')), true);
  assert.equal(inWindow('tuesday', at('2026-12-08T19:00:00Z')), false);
  assert.equal(inWindow('tuesday', at('2026-12-09T13:00:01Z')), false);
  assert.equal(inWindow('friday', at('2026-12-11T01:40:00Z')), false); // Thursday evening
  assert.equal(inWindow('report', at('2026-12-10T05:00:00Z')), false); // Wednesday 23:00
  assert.equal(isScheduledKind('pregame'), false);
  assert.equal(isScheduledKind('manual'), false);
  assert.equal(isScheduledKind('friday'), true);
});

test('lastLocal finds the wall-clock time, across a clock change too', () => {
  assert.equal(lastLocal(2, 360, at('2026-12-12T18:00:00.250Z')).toISOString(), '2026-12-08T12:00:00.000Z');
  assert.equal(lastLocal(2, 360, at('2026-12-08T12:00:00Z')).toISOString(), '2026-12-08T12:00:00.000Z');
  assert.equal(lastLocal(2, 360, at('2026-12-08T11:59:59Z')).toISOString(), '2026-12-01T12:00:00.000Z');
  // Monday Nov 2 (CST); the Tuesday before was still CDT, so 06:00 was 11:00 UTC.
  assert.equal(lastLocal(2, 360, at('2026-11-02T18:00:00Z')).toISOString(), '2026-10-27T11:00:00.000Z');
  // Monday Mar 9 2026 (CDT); the Tuesday before was CST.
  assert.equal(lastLocal(2, 360, at('2026-03-09T18:00:00Z')).toISOString(), '2026-03-03T12:00:00.000Z');
});

test('ratings age: last week\'s numbers, a missed re-pull, or fresh', () => {
  // Week 13: a Saturday-night preview pulled ratings; Tuesday's 06:00 pull failed; the 07:00 snapshot ran.
  const stale = ratingsAge('2026-11-22T04:10:00Z', at('2026-11-24T13:00:01Z'));
  assert.equal(stale.status, 'before_week_pull');
  assert.equal(stale.status === 'before_week_pull' && stale.due.toISOString(), '2026-11-24T12:00:00.000Z');
  // The normal Tuesday: pulled 06:00:02, snapshot 07:00.
  assert.equal(ratingsAge('2026-12-08T12:00:02Z', at('2026-12-08T13:00:01Z')).status, 'fresh');
  // A pull that is running, or only just due, is not missed yet.
  assert.equal(ratingsAge('2026-12-08T12:00:02Z', at('2026-12-08T18:10:00Z')).status, 'fresh');
  const noon = ratingsAge('2026-12-08T12:00:02Z', at('2026-12-08T18:31:00Z'));
  assert.equal(noon.status, 'missed_repull');
  assert.equal(noon.status === 'missed_repull' && noon.due.toISOString(), '2026-12-08T18:00:00.000Z');
  // Wednesday's report snapshot on Tuesday-noon ratings: Wednesday's re-pull did not land.
  const wed = ratingsAge('2026-12-08T18:00:02Z', at('2026-12-10T01:40:00Z'));
  assert.equal(wed.status === 'missed_repull' && wed.due.toISOString(), '2026-12-09T12:00:00.000Z');
  // Friday and Saturday on Wednesday's pull are current; so is Monday.
  for (const now of ['2026-12-12T01:40:00Z', '2026-12-12T18:00:00Z', '2026-12-14T23:00:00Z']) assert.equal(ratingsAge('2026-12-09T12:00:03Z', at(now)).status, 'fresh', now);
  // The next Tuesday: still fine at 06:20, last week's by 06:31.
  assert.equal(ratingsAge('2026-12-09T12:00:03Z', at('2026-12-15T12:20:00Z')).status, 'fresh');
  assert.equal(ratingsAge('2026-12-09T12:00:03Z', at('2026-12-15T12:31:00Z')).status, 'before_week_pull');
});

test('ratingsFetchedAt is the least recently pulled source', () => {
  const db = openDb(':memory:');
  assert.equal(ratingsFetchedAt(db, 2026, 15), null);
  const row = { season: 2026, week: 15, rating: 1, extra: null };
  upsertRatings(db, [
    { ...row, source: 'sp', team: 'Texas', fetched_at: '2026-12-08T12:00:02Z' },
    { ...row, source: 'sp', team: 'Dropped Team', fetched_at: '2026-12-01T12:00:02Z' }, // a team the newer pull no longer lists
    { ...row, source: 'elo', team: 'Texas', fetched_at: '2026-12-06T04:00:00Z' },
    { ...row, week: 14, source: 'fei', team: 'Texas', fetched_at: '2026-12-01T12:00:02Z' },
  ]);
  assert.equal(ratingsFetchedAt(db, 2026, 15), '2026-12-06T04:00:00Z');
});

test('gamesWithKind: any model or ticker of that kind takes the game', () => {
  const db = openDb(':memory:');
  upsertGames(db, [game({ game_id: 1 }), game({ game_id: 2 }), game({ game_id: 3 })]);
  upsertMarkets(db, [1, 2, 3].map((id) => ({ ticker: `T-${id}`, game_id: id, yes_team: 'Texas', close_utc: null })));
  const ins = db.prepare(`INSERT INTO forecasts (game_id, ticker, snapshot_kind, snapshot_utc, model_version, my_prob) VALUES (?, ?, ?, '2026-12-08T13:00:01Z', ?, 0.5)`);
  ins.run(1, 'T-1', 'tuesday', 'v1-blend');
  ins.run(1, 'T-1', 'tuesday', 'v3-anchor');
  ins.run(2, 'T-2', 'pregame', 'v1-blend');
  ins.run(3, 'T-3', 'manual', 'v1-blend');
  assert.deepEqual([...gamesWithKind(db, 'tuesday')], [1]);
  assert.deepEqual([...gamesWithKind(db, 'pregame')], [2]);
  assert.deepEqual([...gamesWithKind(db, 'friday')], []);
});
