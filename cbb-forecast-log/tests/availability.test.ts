import assert from 'node:assert/strict';
import { test } from 'node:test';
import { factPosition, factStatus, localToUtc, teamReportFacts } from '../src/availability';

test('report statuses, positions and posting time', () => {
  assert.equal(factStatus('Out'), 'out');
  assert.equal(factStatus('Game Time Decision'), 'questionable');
  assert.equal(factStatus('Exempt'), null);
  assert.equal(factPosition('G'), 'G');
  assert.equal(factPosition('F/C'), 'F');
  assert.equal(factPosition(null), 'unknown');
  assert.equal(localToUtc('2026-12-12', '10:00:00', 'CT'), '2026-12-12T16:00:00.000Z');
  assert.equal(localToUtc('2027-03-20', '10:00:00', 'ET'), '2027-03-20T14:00:00.000Z');
});

test('team report: Available kept only when it clears something; long-term Out is season scope', () => {
  const g = { game_key: 'k', report_type: 'Initial', publish_date: '2026-12-12', posted_time: '10:00:00', time_zone: 'CT', kickoff_date: '2026-12-12', kickoff_time: null, location: null, neutral: false, teams: [] };
  const t = { team: 'Oklahoma', opponent: 'Oklahoma State', rows: [
    { pos: 'G', jersey: '1', name: 'A One', status: 'Out', exempt: null },
    { pos: 'F', jersey: '2', name: 'B Two', status: 'Out', exempt: 'Out' },
    { pos: 'G', jersey: '3', name: 'C Three', status: 'Available', exempt: null },
    { pos: 'G', jersey: '4', name: 'D "Dee" Four', status: 'Available', exempt: null },
    { pos: null, jersey: null, name: '#5 E Five', status: 'Questionable', exempt: 'NonExempt' },
  ] };
  const r = teamReportFacts('SEC-MBB', null, g, t, (n) => n === 'D Four')!;
  assert.equal(r.as_of, '2026-12-12T16:00:00.000Z');
  assert.deepEqual(r.facts.map((f) => [f.player, f.status, f.scope, f.game_ref]), [
    ['A One', 'out', 'game', 'upcoming'], ['B Two', 'out', 'season', 'season'], ['D Four', 'available', 'game', 'upcoming'], ['E Five', 'questionable', 'game', 'upcoming'],
  ]);
});
