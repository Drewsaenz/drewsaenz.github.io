import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/config';
import { matcher, resolveSubject } from '../src/watchlists';
import { config } from './helpers';

const w = config().watchlists[0];

test('matcher: whole words, any case, across line-wrapped spaces, punctuation in aliases', () => {
  const re = matcher(w);
  assert.ok(re.test('the PROPERTY  TAX fight'));
  assert.ok(re.test('said Lt. Gov. Patrick on Friday'));
  assert.ok(re.test('dan patrick came out'));
  assert.ok(!re.test('improperty taxes'));
  assert.ok(!re.test('Dan Patricks'));
  assert.ok(!re.test('a story about dog parks'));
});

test('resolveSubject: exact alias, unique partial, and no guess when ambiguous or unknown', () => {
  assert.equal(resolveSubject(w, 'Governor Abbott'), 'Greg Abbott');
  assert.equal(resolveSubject(w, 'Patrick'), 'Dan Patrick');
  assert.equal(resolveSubject(w, 'Lt. Gov. Dan Patrick'), 'Dan Patrick');
  assert.equal(resolveSubject(w, 'Morgan Hale'), null);
  const two = parseConfig({ watchlists: [{ id: 'x', name: 'x', entities: [{ name: 'Ann Smith' }, { name: 'Bob Smith' }] }] }).watchlists[0];
  assert.equal(resolveSubject(two, 'Smith'), null);
});

test('config: rejects duplicate ids and a watchlist that can never match', () => {
  assert.throws(() => parseConfig({ watchlists: [{ id: 'a', name: 'A', terms: ['x'] }, { id: 'a', name: 'B', terms: ['y'] }] }), /duplicate/);
  assert.throws(() => parseConfig({ watchlists: [{ id: 'a', name: 'A' }] }), /nothing would ever match/);
  assert.throws(() => parseConfig({ watchlists: [{ id: 'Bad Id', name: 'A', terms: ['x'] }] }));
});
