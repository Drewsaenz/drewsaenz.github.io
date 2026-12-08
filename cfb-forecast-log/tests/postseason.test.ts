import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadCfbdConfig } from '../src/config';
import { MAX_LEAD_DAYS, decide, tooEarlyFor } from '../src/grading';
import { loadV4Inputs } from '../src/model/v4-inputs';
import { loadModelV4Config, weeksMissed } from '../src/model/v4';
import { currentWeek, lastRegularWeek, nextTuesdayEdge, withPostseasonWeeks } from '../src/season';
import { CfbdClient } from '../src/sources/cfbd';
import type { GameRow } from '../src/types';

const game = (game_id: number, week: number, kickoff_utc: string, home_team: string, away_team: string, fbs = true): GameRow => ({
  game_id, season: 2026, week, kickoff_utc, home_team, away_team, neutral_site: 1, home_points: null, away_points: null, completed: 0, fbs,
});

const REGULAR = [
  game(1, 14, '2026-12-05T21:00:00.000Z', 'Georgia', 'Texas'),
  game(2, 15, '2026-12-12T20:00:00.000Z', 'Army', 'Navy'),
  game(3, 16, '2026-12-19T19:00:00.000Z', 'Montana State', 'Mercer', false), // an FCS semifinal the regular feed carries
];
// CFBD calls every one of these "week 1".
const POST = [
  game(10, 1, '2026-12-12T17:00:00.000Z', 'South Carolina State', 'Jackson State', false), // same day as Army-Navy
  game(11, 1, '2026-12-15T22:30:00.000Z', 'Tulsa', 'Kennesaw State'), // Tuesday afternoon
  game(12, 1, '2026-12-22T02:00:00.000Z', 'Boise State', 'Ohio'), // Monday night, Central
  game(13, 1, '2026-12-22T20:00:00.000Z', 'Toledo', 'Rice'), // the next Tuesday
  game(14, 1, '2027-01-02T00:30:00.000Z', 'Oregon', 'Miami'),
  game(15, 1, '2027-01-19T00:30:00.000Z', 'Texas', 'Indiana'), // a Monday night title game
];

test('a snapshot week ends on Tuesday 10:00 UTC', () => {
  const iso = (t: number) => new Date(t).toISOString();
  assert.equal(iso(nextTuesdayEdge('2026-12-12T20:00:00.000Z')), '2026-12-15T10:00:00.000Z');
  assert.equal(iso(nextTuesdayEdge('2026-12-15T02:00:00.000Z')), '2026-12-15T10:00:00.000Z'); // Monday night game
  assert.equal(iso(nextTuesdayEdge('2026-12-15T12:00:00.000Z')), '2026-12-22T10:00:00.000Z');
});

test('bowl and playoff games get their own week numbers, counted on from the last regular week', () => {
  assert.equal(lastRegularWeek(REGULAR), 15); // the FCS playoff week does not count
  const weeks = withPostseasonWeeks(REGULAR, POST);
  assert.deepEqual(weeks.map((g) => g.week), [15, 16, 16, 17, 18, 20]);
  assert.ok(weeks.every((g) => g.postseason));
  assert.equal(lastRegularWeek([...REGULAR, ...weeks]), 15);
});

test('the week pointer walks through the bowl weeks', () => {
  const all = [...REGULAR, ...withPostseasonWeeks(REGULAR, POST)];
  assert.equal(currentWeek(all, new Date('2026-12-08T13:00:00.000Z')), 15);
  assert.equal(currentWeek(all, new Date('2026-12-15T13:00:00.000Z')), 16); // Tuesday 07:00 Central
  assert.equal(currentWeek(all, new Date('2026-12-21T13:00:00.000Z')), 16);
  assert.equal(currentWeek(all, new Date('2026-12-22T13:00:00.000Z')), 17);
  assert.equal(currentWeek(all, new Date('2027-01-05T13:00:00.000Z')), 20); // nothing in week 19: the next game's week
  assert.equal(currentWeek(all, new Date('2027-02-01T13:00:00.000Z')), 20);
});

test('a scheduled snapshot leaves a game alone when resolve would void the row as too early', () => {
  const now = new Date('2027-01-05T13:00:00.000Z');
  const title = POST[5];
  assert.equal(tooEarlyFor(title.kickoff_utc, now), true);
  const early = decide({ id: 1, game_id: 15, yes_team: 'Texas', snapshot_kind: 'tuesday', snapshot_utc: now.toISOString(), stored_kickoff_utc: title.kickoff_utc }, { ...title, completed: 1, home_points: 30, away_points: 20 }, new Date('2027-01-20T12:00:00.000Z'));
  assert.equal(early.kind, 'void');
  assert.equal(tooEarlyFor(title.kickoff_utc, new Date('2027-01-12T13:00:00.000Z')), false);
  assert.equal(tooEarlyFor(new Date(now.getTime() + MAX_LEAD_DAYS * 86_400_000).toISOString(), now), false);
});

function seed(dir: string, url: string, body: unknown) {
  const key = crypto.createHash('sha1').update(url).digest('hex');
  fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ fetched_at: new Date().toISOString(), url, body }));
}
const raw = (g: GameRow, seasonType: string) => ({
  id: g.game_id, season: 2026, week: g.week, seasonType, startDate: g.kickoff_utc, homeTeam: g.home_team, awayTeam: g.away_team, neutralSite: true,
  homeClassification: g.fbs ? 'fbs' : 'fcs', awayClassification: g.fbs ? 'fbs' : 'fcs', completed: false, homePoints: null, awayPoints: null,
});

test('the live schedule and lines include the postseason feed; fits and a config without it do not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfbd-post-'));
  const cfg = { ...loadCfbdConfig(), base_url: 'http://127.0.0.1:9' }; // nothing listens there: every answer comes from the seeded cache
  assert.equal(cfg.postseason_type, 'postseason');
  seed(dir, `${cfg.base_url}/games?seasonType=regular&year=2026`, REGULAR.map((g) => raw(g, 'regular')));
  seed(dir, `${cfg.base_url}/games?seasonType=postseason&year=2026`, POST.map((g) => raw(g, 'postseason')));
  const client = new CfbdClient('k', cfg, dir);
  const games = await client.games(2026);
  assert.equal(games.length, REGULAR.length + POST.length);
  assert.deepEqual(games.filter((g) => g.postseason).map((g) => [g.game_id, g.week]), [[10, 15], [11, 16], [12, 16], [13, 17], [14, 18], [15, 20]]);
  assert.equal(await client.lastRegularWeek(2026), 15);
  assert.deepEqual((await client.games(2026, { historical: true })).map((g) => g.game_id), [1, 2, 3]);
  assert.deepEqual((await new CfbdClient('k', { ...cfg, postseason_type: undefined }, dir).games(2026)).map((g) => g.game_id), [1, 2, 3]);

  const line = (g: GameRow, spread: number) => ({ id: g.game_id, homeTeam: g.home_team, awayTeam: g.away_team, lines: [{ provider: 'DraftKings', spread, overUnder: 50 }] });
  seed(dir, `${cfg.base_url}/lines?seasonType=regular&week=16&year=2026`, []);
  seed(dir, `${cfg.base_url}/lines?seasonType=regular&week=15&year=2026`, [line(REGULAR[1], -6.5)]);
  seed(dir, `${cfg.base_url}/lines?seasonType=postseason&year=2026`, POST.map((g, i) => line(g, -1 - i)));
  assert.deepEqual((await client.lines(2026, 16)).map((l) => [l.game_id, l.spread]), [[11, -2], [12, -3]]);
  assert.deepEqual((await client.lines(2026, 15)).map((l) => [l.game_id, l.spread]), [[2, -6.5], [10, -1]]); // the last regular week plus a bowl played that day
  seed(dir, `${cfg.base_url}/lines?seasonType=regular&week=14&year=2026`, []);
  assert.deepEqual(await client.lines(2026, 14), []); // no postseason call for a week without bowls
  fs.rmSync(dir, { recursive: true });
});

test('in bowl weeks the QB check reads the postseason so far, then the last regular weeks', async () => {
  const calls: string[] = [];
  const att = (team: string, player: string, stat: number) => ({ player, team, position: 'QB', statType: 'ATT', stat });
  const stub = {
    lastRegularWeek: async () => 15,
    playerStats: async (_s: number, category: string, weeks?: { start: number; end: number }, postseason = false) => {
      if (category !== 'passing') return [];
      calls.push(postseason ? 'post' : String(weeks!.start));
      if (postseason) return [att('Texas', 'Backup Guy', 30)];
      return weeks!.start === 13 ? [att('Texas', 'Arch Manning', 35), att('Rice', 'Some Starter', 28)] : [];
    },
  } as unknown as CfbdClient;
  const cfg = loadModelV4Config();
  const wk17 = await loadV4Inputs(stub, cfg, 2026, 17);
  assert.deepEqual(calls, ['post', '15', '14', '13']);
  assert.equal(weeksMissed(wk17.weekly, 'Texas', 'Arch Manning'), 1); // sat out the team's first playoff game
  assert.equal(weeksMissed(wk17.weekly, 'Rice', 'Some Starter'), 0); // last played in week 13: still found a month later
  calls.length = 0;
  await loadV4Inputs(stub, cfg, 2026, 16);
  assert.deepEqual(calls, ['post', '15', '14', '13']);
  calls.length = 0;
  await loadV4Inputs(stub, cfg, 2026, 10);
  assert.deepEqual(calls, ['9', '8', '7']); // the regular season is unchanged
});
