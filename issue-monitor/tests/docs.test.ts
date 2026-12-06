import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDoc, relevantWindows, renderDoc } from '../src/docs';
import { matcher } from '../src/watchlists';
import { config, fixture } from './helpers';

test('parseDoc: a TranscriptGPT transcript is timed, youtube, dated by publish time', () => {
  const d = parseDoc(fixture('transcript.md'), 'x.md');
  assert.equal(d.meta.kind, 'youtube');
  assert.equal(d.timed, true);
  assert.equal(d.meta.as_of, '2026-12-05T02:00:00.000Z');
  assert.equal(d.meta.as_of_source, 'published');
  assert.equal(d.lines[2].t, 25);
  assert.equal(d.meta.title, 'Capitol Roundup: the property tax fight');
});

test('renderDoc -> parseDoc round trip keeps quotes in titles and marks rss, untimed', () => {
  const md = renderDoc({ title: 'He said "no" to it', channel: 'Capitol Wire', url: 'https://example.test/a', source: 'rss', published: '2026-12-04T22:10:00.000Z', paragraphs: ['One.', 'Two.'] });
  const d = parseDoc(md);
  assert.equal(d.meta.title, 'He said "no" to it');
  assert.equal(d.meta.kind, 'rss');
  assert.equal(d.timed, false);
  assert.deepEqual(d.lines.map((l) => l.text), ['He said "no" to it', 'One.', 'Two.']);
});

test('relevantWindows: only matching text; a title match alone keeps the first window', () => {
  const re = matcher(config().watchlists[0]);
  assert.equal(relevantWindows(parseDoc(fixture('transcript.md')), re).length, 1);
  const off = parseDoc('---\ntitle: "Dog park"\nurl: https://example.test/d\nsaved: 2026-12-05T00:00:00Z\n---\n\nNothing here.\n');
  assert.equal(relevantWindows(off, re).length, 0);
  const titled = parseDoc('---\ntitle: "Property tax vote"\nurl: https://example.test/e\nsaved: 2026-12-05T00:00:00Z\n---\n\nThe chamber voted.\n');
  assert.equal(relevantWindows(titled, re).length, 1);
});

test('parseDoc: a file with no date has an empty as_of', () => {
  assert.equal(parseDoc('---\ntitle: "x"\nurl: https://example.test/x\n---\n\ntext\n').meta.as_of, '');
});
