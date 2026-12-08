import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb, upsertGames, type Db } from '../src/db';
import type { Starter } from '../src/model/v2';
import { coachChanges, coachRole, coachRoleStrict, latestStatuses, loadModelV4Config, seasonStartIso, type TeamAdjustment } from '../src/model/v4';
import { depthChart } from '../src/model/v43';
import { MODEL_V6_FILE, fitRidgeLogistic, loadModelV5Config, predictV5, symmetricV1 } from '../src/model/v5';
import { alreadyOut, alreadyOutLatest, freshAdjustment } from '../src/model/v51';
import { game } from './helpers';

const v43 = loadModelV4Config('model-v4.3.json');
const v44 = loadModelV4Config('model-v4.4.json');
const v6 = loadModelV5Config(MODEL_V6_FILE);

let n = 0;
interface F {
  team?: string;
  player: string | null;
  status?: string;
  as_of: string;
  channel: string;
  position?: string;
  scope?: string;
  official?: boolean;
  game_ref?: string;
  role?: string;
  detail?: string;
}
function fact(db: Db, f: F) {
  n += 1;
  const team = f.team ?? 'Texas';
  db.prepare(
    `INSERT INTO news_facts (source_url, source_channel, source_title, as_of, team_raw, team, player, position, status, scope, game_ref, role, detail, confidence, timestamp_sec, extracted_at, model)
     VALUES (?, ?, 't', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'x', ?)`,
  ).run(`https://s${n}.example/a`, f.channel, f.as_of, team, team, f.player, f.position ?? 'WR', f.status ?? 'unknown', f.scope ?? 'game', f.game_ref ?? 'upcoming', f.role ?? 'none', f.detail ?? 'd', f.official ? 1 : 0.9, f.official ? 'availability-report' : 'claude-haiku-5-5');
}
/** Texas played Nov 21 and plays Nov 28; a third game Nov 14 gives "the game before the previous one". */
function texas(): Db {
  const db = openDb(':memory:');
  upsertGames(db, [
    game({ game_id: 1, season: 2026, week: 11, home_team: 'Texas', away_team: 'LSU', kickoff_utc: '2026-11-14T20:30:00Z' }),
    game({ game_id: 2, season: 2026, week: 12, home_team: 'Texas', away_team: 'Arkansas', kickoff_utc: '2026-11-21T20:30:00Z' }),
    game({ game_id: 3, season: 2026, week: 13, home_team: 'Texas A&M', away_team: 'Texas', kickoff_utc: '2026-11-28T00:30:00Z' }),
    game({ game_id: 4, season: 2026, week: 14, home_team: 'Georgia', away_team: 'Texas', kickoff_utc: '2026-12-05T21:00:00Z' }),
  ]);
  return db;
}
const TUE = '2026-11-24T13:00:00.000Z'; // Tuesday before the Nov 28 game; no report yet this week
const status = (db: Db, cfg: typeof v44, at = TUE, team = 'Texas') => Object.fromEntries(latestStatuses(db, cfg, team, at).map((s) => [s.player, s.status]));

test('v4.4 is v4.3 plus rules 2 and the game-hours window; v6 reads it, has no intercept and a line-point injury prior', () => {
  const { model_version: a, created_at: _a, _note: _n, rules, sources: s44, ...rest44 } = v44;
  const { model_version: b, created_at: _b, _note: _m, sources: s43, ...rest43 } = v43;
  assert.equal(a, 'v4.4-avail');
  assert.equal(rules, 2);
  assert.deepEqual(rest44, rest43);
  assert.deepEqual(s44, { ...s43, game_hours: 4 });
  assert.equal(v43.rules, undefined);
  assert.equal(v6.model_version, 'v6-fused');
  assert.equal(v6.injury_model_version, 'v4.4-avail');
  assert.equal(v6.symmetric, true);
  assert.equal(v6.priors.a0, 0);
  // One injury point is worth one point of the Vegas line at pick'em: 4 * phi(0) / 13.5.
  assert.ok(Math.abs(v6.priors.c - (4 * 0.3989423) / 13.5) < 1e-4);
  if (v6.coefs) assert.equal(v6.coefs.a0, 0);
});

test('rules 2: the status is the one more than half of the outlets support, not the second most severe', () => {
  const db = texas();
  const say = (channel: string, st: string, hour: number) => fact(db, { player: 'Ryan Wingo', status: st, as_of: `2026-11-23T${String(hour).padStart(2, '0')}:00:00Z`, channel });
  say('A', 'out', 1);
  say('B', 'out', 2);
  say('C', 'questionable', 3);
  say('D', 'questionable', 4);
  say('E', 'questionable', 5);
  say('F', 'available', 6);
  say('G', 'available', 7);
  assert.equal(status(db, v43)['Ryan Wingo'], 'out'); // two of seven
  assert.equal(status(db, v44)['Ryan Wingo'], 'questionable'); // five of seven say at least questionable
  // Two outlets: still the status both support. Three: two of three.
  const two = texas();
  fact(two, { player: 'Ryan Wingo', status: 'out', as_of: '2026-11-23T01:00:00Z', channel: 'A' });
  fact(two, { player: 'Ryan Wingo', status: 'doubtful', as_of: '2026-11-23T02:00:00Z', channel: 'B' });
  assert.equal(status(two, v44)['Ryan Wingo'], 'doubtful');
  fact(two, { player: 'Ryan Wingo', status: 'out', as_of: '2026-11-23T03:00:00Z', channel: 'C' });
  assert.equal(status(two, v44)['Ryan Wingo'], 'out');
  // One outlet is still not enough.
  const one = texas();
  fact(one, { player: 'Ryan Wingo', status: 'out', as_of: '2026-11-23T01:00:00Z', channel: 'A' });
  assert.deepEqual(status(one, v44), {});
});

test('rules 2: shows cannot lower an official Out, but can still move an official Questionable', () => {
  const db = texas();
  const REPORT = '2026-11-26T01:10:00.000Z';
  fact(db, { player: 'Colin Simmons', status: 'out', position: 'EDGE', as_of: REPORT, channel: 'SEC availability report', official: true });
  fact(db, { player: 'Ryan Wingo', status: 'questionable', as_of: REPORT, channel: 'SEC availability report', official: true });
  for (const [i, ch] of ['A', 'B'].entries()) {
    fact(db, { player: 'Colin Simmons', status: 'returning', position: 'EDGE', as_of: `2026-11-26T1${i}:00:00Z`, channel: ch });
    fact(db, { player: 'Ryan Wingo', status: 'available', as_of: `2026-11-26T1${i}:30:00Z`, channel: ch });
  }
  const AT = '2026-11-27T13:00:00.000Z';
  assert.equal(status(db, v43, AT)['Colin Simmons'], 'returning');
  assert.equal(status(db, v44, AT)['Colin Simmons'], 'out');
  assert.equal(status(db, v44, AT)['Ryan Wingo'], 'available');
  // News can still make an official status worse.
  for (const ch of ['A', 'B']) fact(db, { player: 'Ryan Wingo', status: 'out', as_of: '2026-11-27T02:00:00Z', channel: ch });
  assert.equal(status(db, v44, AT)['Ryan Wingo'], 'out');
});

test('rules 2: a season-long Out is dropped once a later official report does not list him Out, or two outlets clear him', () => {
  // Texas, Richard Wesley: "out for the season" on two shows, then Available on the game-day report, played, and was still Out the next Tuesday.
  const db = texas();
  fact(db, { player: 'Richard Wesley', status: 'out', scope: 'season', position: 'EDGE', as_of: '2026-11-12T01:55:00Z', channel: 'SB Nation' });
  fact(db, { player: 'Richard Wesley', status: 'out', scope: 'season', position: 'EDGE', as_of: '2026-11-20T14:23:00Z', channel: 'Inside Texas Football' });
  const DEC1 = '2026-12-01T13:00:00.000Z';
  assert.equal(status(db, v44, DEC1)['Richard Wesley'], 'out'); // nothing has cleared him yet
  fact(db, { player: 'Richard Wesley', status: 'available', position: 'EDGE', as_of: '2026-11-27T23:00:00Z', channel: 'SEC availability report', official: true });
  assert.equal(status(db, v43, DEC1)['Richard Wesley'], 'out');
  assert.equal(status(db, v44, DEC1)['Richard Wesley'], undefined);
  // A player the latest report still lists Out stays out.
  fact(db, { player: 'Trevor Goosby', status: 'out', scope: 'season', position: 'OL', as_of: '2026-11-12T02:00:00Z', channel: 'SB Nation' });
  fact(db, { player: 'Trevor Goosby', status: 'out', scope: 'season', position: 'OL', as_of: '2026-11-13T02:00:00Z', channel: 'On Texas Football' });
  fact(db, { player: 'Trevor Goosby', status: 'out', position: 'OL', as_of: '2026-11-27T23:00:00Z', channel: 'SEC availability report', official: true });
  assert.equal(status(db, v44, DEC1)['Trevor Goosby'], 'out');

  // No conference report: two outlets saying he is back do it (a recap counts: he played).
  const ucla = openDb(':memory:');
  upsertGames(ucla, [game({ game_id: 9, season: 2026, week: 13, home_team: 'USC', away_team: 'UCLA', kickoff_utc: '2026-11-28T20:30:00Z' })]);
  const u = (f: Omit<F, 'team'>) => fact(ucla, { ...f, team: 'UCLA' });
  u({ player: 'Nico Iamaleava', status: 'out', scope: 'season', position: 'QB', as_of: '2026-11-10T12:00:00Z', channel: 'ClutchPoints' });
  u({ player: 'Nico Iamaleava', status: 'out', scope: 'season', position: 'QB', as_of: '2026-11-11T12:00:00Z', channel: 'SB Nation' });
  assert.equal(status(ucla, v44, DEC1, 'UCLA')['Nico Iamaleava'], 'out');
  u({ player: 'Nico Iamaleava', status: 'available', position: 'QB', as_of: '2026-11-20T12:00:00Z', channel: 'UCLA Wire', game_ref: 'previous' });
  assert.equal(status(ucla, v44, DEC1, 'UCLA')['Nico Iamaleava'], 'out'); // one outlet is not enough
  u({ player: 'Nico Iamaleava', status: 'returning', position: 'QB', as_of: '2026-11-21T12:00:00Z', channel: 'The Big Lead' });
  assert.equal(status(ucla, v43, DEC1, 'UCLA')['Nico Iamaleava'], 'out');
  assert.equal(status(ucla, v44, DEC1, 'UCLA')['Nico Iamaleava'], undefined);
});

test('rules 2: one outlet with two statuses at the same instant counts as the more severe, whatever the row order', () => {
  for (const order of [['available', 'questionable'], ['questionable', 'available']]) {
    const db = texas();
    for (const st of order) fact(db, { player: 'Ryan Wingo', status: st, as_of: '2026-11-23T10:00:00Z', channel: 'A' });
    fact(db, { player: 'Ryan Wingo', status: 'questionable', as_of: '2026-11-23T11:00:00Z', channel: 'B' });
    assert.equal(status(db, v44)['Ryan Wingo'], 'questionable');
  }
});

test('v4.4: news posted while the previous game was being played is about that game', () => {
  // Oklahoma State, week 13: two stories an hour after kickoff still called the QB questionable for that night.
  const db = texas();
  fact(db, { player: 'Ryan Wingo', status: 'questionable', as_of: '2026-11-21T21:40:00Z', channel: 'A' });
  fact(db, { player: 'Ryan Wingo', status: 'questionable', as_of: '2026-11-21T21:50:00Z', channel: 'B' });
  assert.equal(status(db, v43)['Ryan Wingo'], 'questionable');
  assert.equal(status(db, v44)['Ryan Wingo'], undefined);
  // After the game it is news for the next one.
  fact(db, { player: 'Ryan Wingo', status: 'doubtful', as_of: '2026-11-22T03:00:00Z', channel: 'A' });
  fact(db, { player: 'Ryan Wingo', status: 'doubtful', as_of: '2026-11-22T04:00:00Z', channel: 'B' });
  assert.equal(status(db, v44)['Ryan Wingo'], 'doubtful');
});

test('coachRoleStrict: the title has to belong to the coach the fact names', () => {
  const schools = ['Florida State', 'Cincinnati', 'Michigan', 'Texas A&M', 'Texas', 'NC State', 'Oregon', 'Georgia Tech', 'Indiana', 'TCU', 'Baylor'];
  const role = (team: string, name: string | null, detail: string, leaving = false) => coachRoleStrict(detail, name, team, schools, leaving);
  // Head-coach changes.
  assert.equal(role('Florida State', 'Mike Norvell', 'Head coach Mike Norvell was fired by Florida State.', true), 'head');
  assert.equal(role('Florida State', 'Mike Norvell', 'Florida State dismissed head coach Mike Norvell on November 1 following a 36-24 loss to Clemson.', true), 'head');
  assert.equal(role('Florida State', 'Norvell', 'Head coach Mike Norvell was fired, and Rick Stockstill took over as interim head coach.', true), 'head');
  assert.equal(role('Florida State', 'Rick Stockstill', 'Rick Stockstill was appointed interim head coach and will lead the program against Boston College.'), 'head');
  assert.equal(role('Florida State', 'Rick Stockstill', 'Interim coach Rick Stockstill takes over for Florida State.'), 'head');
  assert.equal(role('TCU', 'Andy Avalos', 'Defensive coordinator Andy Avalos was named interim head coach.'), 'head');
  assert.equal(role('TCU', 'Andy Avalos', "Andy Avalos, TCU's defensive coordinator, is the interim head coach for the Thanksgiving game against Texas Tech."), 'head');
  assert.equal(role('NC State', 'Dave Doeren', 'Dave Doeren was fired as NC State head coach, and the team is now led by an interim coach.', true), 'head');
  assert.equal(role('Baylor', null, 'Head coach was fired by Baylor before its game against UCF, as stated by the host.', true), 'head');
  // Not head-coach changes, though "head coach" appears (coachRole called each of these one).
  const notHead: [string, string | null, string, boolean][] = [
    ['Georgia Tech', 'Jafar Williams', 'Wide receivers coach Jafar Williams was fired by head coach Brent Key.', true],
    ['Michigan', 'Jay Hill', "Defensive coordinator Jay Hill left after being hired as Cincinnati's new head coach.", true],
    ['Oregon', 'Drew Mehringer', 'Offensive coordinator Drew Mehringer was fired in the middle of the season as head coach Dan Lanning shook up his staff.', true],
    ['Georgia Tech', null, 'Head coach Brent Key fired four assistants after the home loss to Louisville on Nov. 7.', true],
  ];
  for (const [team, name, detail, leaving] of notHead) {
    assert.equal(coachRole(detail), 'head', detail);
    assert.notEqual(role(team, name, detail, leaving), 'head', detail);
  }
  assert.equal(role('Oregon', 'Drew Mehringer', 'Head coach Dan Lanning fired offensive coordinator Drew Mehringer.', true), 'coordinator');
  assert.equal(role('Oregon', 'Dan Lanning', 'Offensive coordinator was fired by Oregon head coach Dan Lanning after losing at Illinois.', true), 'coordinator');
  assert.equal(role('Georgia Tech', 'Brent Key', 'Georgia Tech coach Brent Key fired four assistants, including the defensive coordinator and offensive line coach, during the week.', true), 'coordinator');
  assert.equal(role('Texas A&M', 'Mike Norvell', "Former Florida State head coach Mike Norvell has been hired as Texas A&M's new offensive coordinator."), 'coordinator');
  assert.equal(role('Michigan', 'Jay Hill', "Jay Hill was hired as Cincinnati's new head coach."), 'other'); // another school's job
  assert.equal(role('Florida State', 'Ernie Sims', 'Linebackers coach Ernie Sims was promoted to interim defensive coordinator and is overseeing the defense.'), 'coordinator');
  // A head coach who is only mentioned is no change.
  assert.equal(role('Indiana', 'Cignetti', 'Coach Curt Cignetti has not named a starter for Seattle; Grant Wilson started against USC.'), 'other');
});

function seminoles(): Db {
  const db = openDb(':memory:');
  upsertGames(db, [
    game({ game_id: 1, season: 2026, week: 9, home_team: 'Florida State', away_team: 'Clemson', kickoff_utc: '2026-10-31T23:30:00Z' }),
    game({ game_id: 2, season: 2026, week: 10, home_team: 'Boston College', away_team: 'Florida State', kickoff_utc: '2026-11-07T17:00:00Z' }),
    game({ game_id: 3, season: 2026, week: 13, home_team: 'Florida State', away_team: 'Florida', kickoff_utc: '2026-11-28T20:30:00Z' }),
  ]);
  const c = (f: Omit<F, 'team' | 'position' | 'channel'>) => fact(db, { ...f, team: 'Florida State', position: 'coach', channel: `ch${n}` });
  c({ player: 'Mike Norvell', status: 'out', as_of: '2026-11-05T12:00:00Z', detail: 'Head coach Mike Norvell was fired by Florida State.' });
  c({ player: 'Rick Stockstill', status: 'available', as_of: '2026-11-05T13:00:00Z', detail: 'Rick Stockstill was appointed interim head coach and will lead the program against Boston College.' });
  c({ player: 'Tony White', status: 'out', as_of: '2026-11-06T12:00:00Z', detail: 'Defensive coordinator Tony White was fired by Florida State.' });
  // The same firing, retold for weeks, with the names caption software produces.
  for (const day of ['12', '19', '24', '30']) {
    c({ player: 'Mike Norvell', status: 'out', as_of: `2026-11-${day}T12:00:00Z`, detail: 'Head coach Mike Norvell was fired by Florida State on Nov. 1.' });
    c({ player: day === '24' ? 'Rick Stock' : 'Rick Stockstill', status: 'available', as_of: `2026-11-${day}T13:00:00Z`, detail: 'Interim head coach Rick Stockstill is leading Florida State.' });
  }
  c({ player: null, status: 'available', as_of: '2026-11-25T12:00:00Z', detail: "Interim head coach will lead the team in this game after Norvell's firing." });
  return db;
}

test('rules 2: a coaching change is dated by its first mention, so a retold firing stops being recent', () => {
  const db = seminoles();
  const heads = (cfg: typeof v44, at: string) => coachChanges(db, cfg, 'Florida State', at).filter((c) => c.role === 'head');
  // The week it happened: both versions see it.
  assert.equal(heads(v43, '2026-11-06T13:00:00.000Z').length > 0, true);
  const first = heads(v44, '2026-11-06T13:00:00.000Z');
  assert.deepEqual(first.map((c) => c.as_of).sort(), ['2026-11-05T12:00:00Z', '2026-11-05T13:00:00Z']);
  // Four weeks later v4.3 still calls it a change from the last few days; v4.4 does not.
  const DEC1 = '2026-12-01T13:00:00.000Z';
  assert.equal(heads(v43, DEC1).length > 0, true);
  assert.deepEqual(heads(v44, DEC1), []);
  // Inside the window it keeps its first date, and "Rick Stock" and the unnamed mention are not new changes.
  const mid = heads(v44, '2026-11-25T13:00:00.000Z');
  assert.equal(mid.every((c) => c.as_of < '2026-11-06'), true);
  // So the fresh-news filter can drop it once a game has been played since.
  const adj: TeamAdjustment = { team: 'Florida State', points: 1, items: [], coach: mid, coachPoints: 1 };
  assert.equal(freshAdjustment(db, v44, adj, '2026-11-25T13:00:00.000Z', 0).coachPoints, 0);
  const week1: TeamAdjustment = { team: 'Florida State', points: 1, items: [], coach: first, coachPoints: 1 };
  assert.equal(freshAdjustment(db, v44, week1, '2026-11-06T13:00:00.000Z', 0).coachPoints, 1);
  // The coordinator is his own change, at the cheaper role.
  assert.deepEqual(coachChanges(db, v44, 'Florida State', '2026-11-10T13:00:00.000Z').filter((c) => c.role === 'coordinator').map((c) => c.name), ['Tony White']);
});

test('rules 2: a January date belongs to the season that started the previous July', () => {
  assert.equal(seasonStartIso('2026-12-20T00:00:00Z'), '2026-07-01T00:00:00.000Z');
  assert.equal(seasonStartIso('2027-01-01T18:00:00Z'), '2027-07-01T00:00:00.000Z'); // v4 to v4.3
  assert.equal(seasonStartIso('2027-01-01T18:00:00Z', true), '2026-07-01T00:00:00.000Z');
  assert.equal(seasonStartIso('2026-09-05T18:00:00Z', true), '2026-07-01T00:00:00.000Z');
  // A season-long Out stated in November still counts for a New Year's Day bowl.
  const db = openDb(':memory:');
  upsertGames(db, [game({ game_id: 1, season: 2026, week: 14, home_team: 'Georgia', away_team: 'Texas', kickoff_utc: '2026-12-05T21:00:00Z' })]);
  for (const ch of ['A', 'B']) fact(db, { player: 'Trevor Goosby', status: 'out', scope: 'season', position: 'OL', as_of: '2026-11-12T02:00:00Z', channel: ch });
  const NYD = '2027-01-01T15:00:00.000Z';
  assert.equal(status(db, v43, NYD)['Trevor Goosby'], undefined);
  assert.equal(status(db, v44, NYD)['Trevor Goosby'], 'out');
});

test('rules 2: one benched and one undecided outlet after two called him the starter is an open job', () => {
  const db = openDb(':memory:');
  upsertGames(db, [game({ game_id: 1, season: 2026, week: 11, home_team: 'Texas A&M', away_team: 'Tennessee', kickoff_utc: '2026-11-14T20:30:00Z' })]);
  const reed: Starter = { team: 'Texas A&M', player: 'Marcel Reed', attempts: 287, share: 0.92 };
  const q = (f: { role: string; as_of: string; channel: string }) => fact(db, { ...f, team: 'Texas A&M', player: 'Marcel Reed', position: 'QB' });
  q({ role: 'starter', as_of: '2026-11-16T12:00:00Z', channel: 'A' });
  q({ role: 'starter', as_of: '2026-11-16T13:00:00Z', channel: 'B' });
  q({ role: 'benched', as_of: '2026-11-19T12:00:00Z', channel: 'C' });
  q({ role: 'competition', as_of: '2026-11-19T13:00:00Z', channel: 'D' });
  const AT = '2026-11-20T13:00:00.000Z';
  assert.equal(depthChart(db, v43, 'Texas A&M', reed, AT), null);
  assert.equal(depthChart(db, v44, 'Texas A&M', reed, AT)?.status, 'competition');
  // Two outlets calling him the starter after that settle it again.
  q({ role: 'starter', as_of: '2026-11-20T10:00:00Z', channel: 'C' });
  q({ role: 'starter', as_of: '2026-11-20T11:00:00Z', channel: 'D' });
  assert.equal(depthChart(db, v44, 'Texas A&M', reed, AT), null);
});

test('rules 2 fresh-news filter: each outlet’s latest word before the previous game, and that game’s report is the whole truth', () => {
  const PREV = '2026-11-21T20:30:00Z';
  // An outlet said out on Monday and took it back on Thursday: he was not "already out".
  const db = texas();
  fact(db, { player: 'Ryan Wingo', status: 'out', as_of: '2026-11-16T12:00:00Z', channel: 'A' });
  fact(db, { player: 'Ryan Wingo', status: 'available', as_of: '2026-11-19T12:00:00Z', channel: 'A' });
  assert.equal(alreadyOut(db, 'Texas', 'Ryan Wingo', PREV), true);
  assert.equal(alreadyOutLatest(db, v44, 'Texas', 'Ryan Wingo', PREV), false);
  // Another outlet still saying doubtful keeps him out: one is enough, on purpose.
  fact(db, { player: 'Ryan Wingo', status: 'doubtful', as_of: '2026-11-18T12:00:00Z', channel: 'B' });
  assert.equal(alreadyOutLatest(db, v44, 'Texas', 'Ryan Wingo', PREV), true);
  // The official report for that game did not list him: earlier talk is overruled.
  fact(db, { player: 'Colin Simmons', status: 'questionable', position: 'EDGE', as_of: '2026-11-20T01:10:00Z', channel: 'SEC availability report', official: true });
  assert.equal(alreadyOutLatest(db, v44, 'Texas', 'Ryan Wingo', PREV), false);
  // Listed Out on it: already out. A story posted in the first quarter counts for that game too.
  fact(db, { player: 'Trevor Goosby', status: 'out', position: 'OL', as_of: '2026-11-20T01:10:00Z', channel: 'SEC availability report', official: true });
  assert.equal(alreadyOutLatest(db, v44, 'Texas', 'Trevor Goosby', PREV), true);
  fact(db, { player: 'DeAndre Moore', status: 'out', as_of: '2026-11-21T21:30:00Z', channel: 'A' });
  assert.equal(alreadyOut(db, 'Texas', 'DeAndre Moore', PREV), false);
  assert.equal(alreadyOutLatest(db, v44, 'Texas', 'DeAndre Moore', PREV), true);
  // freshAdjustment uses the new reading only for a rules-2 config.
  const adj: TeamAdjustment = { team: 'Texas', points: 2, items: [{ player: 'Ryan Wingo', group: 'REC', status: 'out', points: 2, note: '' }], coach: [], coachPoints: 0 };
  assert.equal(freshAdjustment(db, v43, adj, TUE, 0).points, 0);
  assert.equal(freshAdjustment(db, v44, adj, TUE, 0).points, 2);
});

test('v6: the two markets of a game sum to 1', () => {
  // v1 scores the two sides on their own: 0.62 and 0.37 (sum 0.99).
  const yes = symmetricV1(0.62, 0.37);
  const no = symmetricV1(0.37, 0.62);
  assert.ok(Math.abs(yes + no - 1) < 1e-12);
  assert.ok(yes > 0.62 && yes < 0.63);
  assert.equal(symmetricV1(0.62, null), 0.62);
  const cfg = { ...v6, coefs: { a0: 0, a: 0.84, b: 0.16, c: 0.1182 } };
  for (const pVegas of [0.7, null]) {
    const a = predictV5(cfg, { p1: yes, pVegas, injuryPoints: 1.5, hoursToKickoff: 100 });
    const b = predictV5(cfg, { p1: no, pVegas: pVegas === null ? null : 1 - pVegas, injuryPoints: -1.5, hoursToKickoff: 100 });
    assert.ok(Math.abs(a + b - 1) < 1e-12);
  }
  // An injury point is worth about a point of the line at pick'em: 3 points for the yes side near 50/50 is about 59%.
  const p = predictV5(cfg, { p1: 0.5, pVegas: 0.5, injuryPoints: 3, hoursToKickoff: 100 });
  assert.ok(p > 0.58 && p < 0.6);
});

test('weighted fit: a game logged at two snapshots with half weight each fits like the game once', () => {
  const samples: { f: number[]; y: 0 | 1 }[] = [];
  for (let i = 0; i < 60; i++) {
    const x = (i % 12) / 4 - 1.4;
    samples.push({ f: [1, x, x / 2 + (i % 3) * 0.1, 0], y: (i * 7) % 10 < 5 + x * 2 ? 1 : 0 });
  }
  const prior = [0, 0.84, 0.16, 0.1182];
  const once = fitRidgeLogistic(samples, prior, 40, { fixed: [0, 3] });
  const twiceHalf = fitRidgeLogistic(samples.flatMap((s) => [{ ...s, w: 0.5 }, { ...s, w: 0.5 }]), prior, 40, { fixed: [0, 3] });
  const twiceFull = fitRidgeLogistic([...samples, ...samples], prior, 40, { fixed: [0, 3] });
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(once[i] - twiceHalf[i]) < 1e-9);
  assert.equal(once[0], 0); // no intercept
  assert.equal(once[3], 0.1182); // injury weight held
  // Counting each game twice (as v5's fit did, about three times) moves the fit further from the prior.
  assert.ok(Math.abs(twiceFull[1] - prior[1]) > Math.abs(once[1] - prior[1]));
});
