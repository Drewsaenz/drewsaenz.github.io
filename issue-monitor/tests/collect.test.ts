import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../src/db';
import { listDocs, parseDoc } from '../src/docs';
import { collectFeeds, parseFeed } from '../src/sources/rss';
import { collectX, parseSearch, searchUrl } from '../src/sources/x';
import { config, fixture, tmpDir } from './helpers';

const NOW = new Date('2026-12-06T00:00:00Z');

test('parseFeed: RSS items and Atom entries', () => {
  const rss = parseFeed(fixture('feed.xml'));
  assert.equal(rss.length, 4);
  assert.equal(rss[0].title, 'Senate passes $8 billion property tax package 27-4');
  assert.equal(rss[0].id, 'cw-1001');
  assert.equal(rss[0].author, 'Jordan Reyes');
  const atom = parseFeed(fixture('atom.xml'));
  assert.equal(atom.length, 1);
  assert.equal(atom[0].title, 'Patrick & Abbott split on appraisal cap');
  assert.equal(atom[0].link, 'https://example.test/post-77');
  assert.equal(atom[0].published, '2026-12-05T12:00:00+00:00');
});

test('collectFeeds: saves watchlist matches, fetches a short item\'s page, skips the rest, and is idempotent', async () => {
  const inbox = tmpDir();
  const db = openDb(':memory:');
  const calls: string[] = [];
  const get = async (url: string) => {
    calls.push(url);
    if (url.endsWith('feed.xml')) return fixture('feed.xml');
    if (url.endsWith('appraisal-cap-hearing')) return fixture('page.html');
    if (url.endsWith('dog-park')) return '<article><p>The council voted to fund a dog park on the east side of the city.</p></article>';
    throw new Error(`unexpected GET ${url}`);
  };
  const r1 = await collectFeeds(db, config(), { inbox, now: NOW, get, pageDelayMs: 0 });
  assert.deepEqual(r1, { saved: 2, skipped: 2, failed: 0 });
  const files = listDocs(inbox);
  assert.equal(files.length, 2);
  assert.ok(files.every((f) => f.collection === 'texas politics'));
  const hearing = parseDoc(fs.readFileSync(files.find((f) => /hearing/.test(f.file))!.file, 'utf8'));
  assert.equal(hearing.meta.kind, 'rss');
  assert.equal(hearing.meta.as_of, '2026-12-05T15:30:00.000Z');
  assert.ok(hearing.lines.some((l) => /House Bill 9/.test(l.text)), 'page text replaced the short teaser');
  assert.ok(!hearing.lines.some((l) => /newsletter/.test(l.text)), 'text outside <article> is left out');

  const before = calls.length;
  const r2 = await collectFeeds(db, config(), { inbox, now: NOW, get, pageDelayMs: 0 });
  assert.equal(r2.saved, 0);
  assert.equal(calls.length - before, 1, 'second run reads the feed only: no page refetch');
  assert.equal(listDocs(inbox).length, 2);
});

test('collectFeeds: --all picks up an item older than maxAgeDays; a failing feed is counted, not fatal', async () => {
  const db = openDb(':memory:');
  const get = async (url: string) => (url.endsWith('feed.xml') ? fixture('feed.xml') : fixture('page.html'));
  const r = await collectFeeds(db, config(), { inbox: tmpDir(), now: NOW, get, all: true, pageDelayMs: 0 });
  assert.equal(r.saved, 3);
  const bad = await collectFeeds(openDb(':memory:'), config(), { inbox: tmpDir(), now: NOW, get: async () => { throw new Error('HTTP 503'); } });
  assert.deepEqual(bad, { saved: 0, skipped: 0, failed: 1 });
});

test('collectFeeds: dry run writes nothing and marks nothing', async () => {
  const inbox = tmpDir();
  const db = openDb(':memory:');
  const r = await collectFeeds(db, config(), { inbox, now: NOW, dry: true, get: async () => fixture('feed.xml') });
  assert.equal(r.saved, 1);
  assert.equal(listDocs(inbox).length, 0);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM collected').get() as { n: number }).n, 0);
});

test('x: parses a search response, builds the request, and saves one document per post once', async () => {
  const posts = parseSearch(JSON.parse(fixture('x-search.json')));
  assert.equal(posts[0].url, 'https://x.com/ExampleLtGov/status/1900000000000000001');
  assert.equal(posts[1].username, null);
  const u = new URL(searchUrl('"property tax" lang:en', 50));
  assert.equal(u.origin + u.pathname, 'https://api.x.com/2/tweets/search/recent');
  assert.equal(u.searchParams.get('query'), '"property tax" lang:en');

  const inbox = tmpDir();
  const db = openDb(':memory:');
  const cfg = config({ x: { queries: [{ name: 'q', query: 'property tax', collection: 'x posts' }] } });
  const get = async () => JSON.parse(fixture('x-search.json'));
  assert.equal((await collectX(db, cfg, { inbox, token: 't', now: NOW, get })).saved, 2);
  const again = await collectX(db, cfg, { inbox, token: 't', now: NOW, get });
  assert.deepEqual(again, { saved: 0, skipped: 2, failed: 0 });
  const docs = listDocs(inbox).map((f) => parseDoc(fs.readFileSync(f.file, 'utf8'), f.file));
  assert.equal(docs.length, 2);
  const d = docs.find((x) => x.meta.channel === '@ExampleLtGov (X)')!;
  assert.equal(d.meta.kind, 'x');
  assert.equal(d.meta.as_of, '2026-12-04T22:15:00.000Z');
  assert.ok(path.basename(listDocs(inbox)[0].file).endsWith('.md'));
});
