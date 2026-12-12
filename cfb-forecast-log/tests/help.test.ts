import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glossaryFor, withHelp } from '../src/app/help';

test('withHelp adds the help layer once, just before </body>', () => {
  const out = withHelp('<html><body><p>x</p></body></html>', 'cfb');
  assert.match(out, /<p>x<\/p><style>[\s\S]*<\/script><\/body><\/html>$/);
  assert.equal(out.split('<style>').length, 2);
  assert.ok(out.includes('help-tip'));
  assert.ok(withHelp('no body tag', 'cbb').startsWith('no body tag<style>'));
});

test('each sport gets its own words plus the shared ones, with no client-facing em-dashes', () => {
  const cfb = glossaryFor('cfb');
  const cbb = glossaryFor('cbb');
  assert.ok(cfb['v5.3'] && cfb.kalshi && cfb['against the spread']);
  assert.ok(cbb['+news'] && cbb.kalshi && cbb['home line']);
  assert.equal(cbb['v5.3'], undefined);
  for (const g of [cfb, cbb]) for (const [k, v] of Object.entries(g)) {
    assert.equal(k, k.toLowerCase(), k);
    assert.ok(!v.includes('—'), k);
  }
});

test('the script survives being embedded: no closing script tag inside the glossary', () => {
  assert.ok(!JSON.stringify(glossaryFor('cfb')).includes('</'));
  assert.ok(!JSON.stringify(glossaryFor('cbb')).includes('</'));
});
