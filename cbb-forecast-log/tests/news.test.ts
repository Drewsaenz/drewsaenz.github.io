import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AVAILABILITY_RE, matchPlayer, parseFile, relevantWindows } from '../src/news';

const roster = [{ athleteId: 1, name: 'Solo Ball' }, { athleteId: 2, name: 'Tarris Reed Jr.' }, { athleteId: 3, name: 'Alex Karaban' }, { athleteId: 4, name: 'Jayden Ross' }, { athleteId: 5, name: 'Jaylin Ross' }];

test('matchPlayer: exact, suffix-blind, initial + last name, ambiguous last names stay unmatched', () => {
  assert.equal(matchPlayer(roster, 'Solo Ball')?.athleteId, 1);
  assert.equal(matchPlayer(roster, 'Tarris Reed')?.athleteId, 2);
  assert.equal(matchPlayer(roster, 'Karaban')?.athleteId, 3);
  assert.equal(matchPlayer(roster, 'A. Karaban')?.athleteId, 3);
  assert.equal(matchPlayer(roster, 'J. Ross'), null);
  assert.equal(matchPlayer(roster, 'Nobody Here'), null);
});

test('articles parse into paragraphs with the publish date; windows keep only availability text', () => {
  const md = `---\ntitle: "UConn: Solo Ball injury update"\nchannel: "Roundtable Sports"\nurl: https://x.test/a\npublished: 2026-12-11T15:00:00.000Z\nsaved: 2026-12-12T15:00:00.000Z\n---\n\n# UConn\n\nSolo Ball is questionable for Saturday with an ankle injury.\n\nThe Huskies host Kansas.\n`;
  const { meta, lines } = parseFile(md);
  assert.equal(meta.as_of, '2026-12-11T15:00:00.000Z');
  assert.equal(meta.url, 'https://x.test/a');
  assert.equal(relevantWindows(lines).length, 1);
  assert.equal(AVAILABILITY_RE.test('Kansas beat UConn by twelve'), false);
});
