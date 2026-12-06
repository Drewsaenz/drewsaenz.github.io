import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../src/db';
import { factsSince, parseSpan, renderDigest } from '../src/digest';
import { listDocs, renderDoc } from '../src/docs';
import { batchPrompt, buildBatches, pendingDocs, storeBatch, verifiedQuote, type Fact } from '../src/extract';
import { config, fixture, tmpDir } from './helpers';

const w = config().watchlists[0];

function inbox(): string {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'texas politics'));
  fs.writeFileSync(path.join(dir, 'texas politics', 'show.md'), fixture('transcript.md'));
  fs.writeFileSync(path.join(dir, 'texas politics', 'article.md'), renderDoc({
    title: 'Senate passes property tax package', channel: 'Capitol Wire', url: 'https://example.test/a', source: 'rss', published: '2026-12-04T22:10:00.000Z',
    paragraphs: ['The Senate passed Senate Bill 4 on a 27-4 vote.', '"The House should pass it without changes," Lt. Gov. Dan Patrick said.'],
  }));
  fs.writeFileSync(path.join(dir, 'texas politics', 'dogs.md'), renderDoc({ title: 'Dog park', channel: 'Capitol Wire', url: 'https://example.test/d', source: 'rss', published: '2026-12-04T10:00:00.000Z', paragraphs: ['A park for dogs.'] }));
  return dir;
}

const fact = (over: Partial<Fact>): Fact => ({ segment: 1, subject: 'Dan Patrick', kind: 'statement', actor: null, tone: 'neutral', detail: 'Patrick urged the House to pass the Senate bill unchanged.', quote: null, event_date: null, confidence: 1, timestamp_sec: null, ...over });

test('verifiedQuote: kept only when the source contains it', () => {
  const src = 'He said “The House should pass it without changes,” and left.';
  assert.equal(verifiedQuote('"The House should pass it without changes"', src), '"The House should pass it without changes"');
  assert.equal(verifiedQuote('The House must pass it unchanged', src), null);
  assert.equal(verifiedQuote('it', src), null);
  assert.equal(verifiedQuote(null, src), null);
});

test('pendingDocs + buildBatches: one call covers several documents; off-topic documents carry no segment', () => {
  const db = openDb(':memory:');
  const { pending } = pendingDocs(db, w, listDocs(inbox()));
  assert.equal(pending.length, 3);
  const batches = buildBatches(pending);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].docs.length, 3);
  assert.deepEqual(batches[0].segments.map((s) => s.segment), [1, 2]);
  const prompt = batchPrompt(w, batches[0]);
  assert.match(prompt, /Watchlist: Texas Legislature: property tax \(issue\)/);
  assert.match(prompt, /Dan Patrick \(official\); also written: Lt\. Gov\. Patrick/);
  assert.match(prompt, /video transcript, starts at 0s \| published 2026-12-05/);
  assert.ok(!/Dog park/.test(prompt));
});

test('buildBatches: splits by size, and an oversized document gets batches to itself', () => {
  const db = openDb(':memory:');
  const { pending } = pendingDocs(db, w, listDocs(inbox()));
  const small = buildBatches(pending, 150);
  assert.ok(small.length >= 2);
  assert.deepEqual(small.flatMap((b) => b.segments.map((s) => s.segment)).filter((n) => n === 1).length, small.filter((b) => b.segments.length).length, 'segment numbers restart per batch');
});

test('storeBatch: resolves names, drops unverifiable quotes, dedupes, marks documents done, and the log is append-only', () => {
  const db = openDb(':memory:');
  const files = listDocs(inbox());
  const batch = buildBatches(pendingDocs(db, w, files).pending)[0];
  const art = batch.segments.find((s) => s.source_kind === 'rss')!.segment;
  const vid = batch.segments.find((s) => s.source_kind === 'youtube')!.segment;
  const facts = [
    fact({ segment: art, subject: 'Lt. Gov. Patrick', quote: 'The House should pass it without changes' }),
    fact({ segment: art, subject: 'Lt. Gov. Patrick', detail: 'A repeat of the same fact.' }),
    fact({ segment: vid, subject: 'Patrick', quote: 'pass my bill or else', timestamp_sec: 25 }),
    fact({ segment: vid, subject: 'Texas Taxpayers Alliance', kind: 'advertising', detail: 'Reported to be putting over $1 million into TV.', confidence: 0.2, timestamp_sec: 55 }),
    fact({ segment: 99, subject: 'Nobody' }),
  ];
  const now = new Date('2026-12-05T12:00:00Z');
  const st = storeBatch(db, w, batch, facts, 'manual', now);
  assert.deepEqual(st, { inserted: 3, duplicates: 1, orphaned: 1, quotesDropped: 1 });
  const rows = db.prepare('SELECT subject, subject_raw, quote, source_kind, timestamp_sec FROM facts ORDER BY id').all() as Record<string, unknown>[];
  assert.deepEqual(rows[0], { subject: 'Dan Patrick', subject_raw: 'Lt. Gov. Patrick', quote: 'The House should pass it without changes', source_kind: 'rss', timestamp_sec: null });
  assert.deepEqual(rows[1], { subject: 'Dan Patrick', subject_raw: 'Patrick', quote: null, source_kind: 'youtube', timestamp_sec: 25 });

  assert.equal(pendingDocs(db, w, files).pending.length, 0, 'all three documents, the off-topic one included, are marked done');
  assert.equal(pendingDocs(db, w, files, { force: true }).pending.length, 3);
  assert.throws(() => db.prepare('UPDATE facts SET detail = ?').run('x'), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM facts').run(), /append-only/);

  // Digest: tracked entity first, outlet count, speculation split out, youtube link carries the timestamp, voids hidden.
  const since = '2026-12-04T00:00:00.000Z', until = '2026-12-06T00:00:00.000Z';
  let md = renderDigest(w, factsSince(db, w.id, since, until), since, until);
  assert.match(md, /3 facts from 2 sources/);
  assert.ok(md.indexOf('## Dan Patrick') < md.indexOf('# Unconfirmed'));
  assert.ok(md.indexOf('# Unconfirmed') < md.indexOf('## Texas Taxpayers Alliance'));
  assert.match(md, /"The House should pass it without changes" — \[Capitol Wire\]\(https:\/\/example\.test\/a\), 2026-12-04 · 2 outlets/);
  assert.match(md, /\[Lone Star Politics Show\]\(https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk&t=25s\)/);
  const soft = db.prepare(`SELECT id FROM facts WHERE kind = 'advertising'`).get() as { id: number };
  db.prepare('INSERT INTO fact_voids (fact_id, reason, voided_at) VALUES (?, ?, ?)').run(soft.id, 'misheard', now.toISOString());
  md = renderDigest(w, factsSince(db, w.id, since, until), since, until);
  assert.ok(!/Unconfirmed/.test(md));
  assert.match(renderDigest(w, [], since, until), /Nothing logged/);
});

test('parseSpan', () => {
  assert.equal(parseSpan('24h'), 864e5);
  assert.equal(parseSpan('7d'), 7 * 864e5);
  assert.equal(parseSpan('36'), 36 * 36e5);
  assert.throws(() => parseSpan('soon'));
});
