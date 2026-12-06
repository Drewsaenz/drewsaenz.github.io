/**
 * RSS / Atom collector. For each feed: read it once, and save every recent item that matches at least
 * one watchlist as a document in the inbox. Items with short feed text get one page fetch (2s apart).
 * GET only.
 */
import * as cheerio from 'cheerio';
import type { Config, Feed } from '../config';
import type { Db } from '../db';
import { writeDoc } from '../docs';
import { log } from '../log';
import { getText, sleep } from '../util/http';
import { matcher } from '../watchlists';

export interface FeedItem {
  id: string;
  title: string;
  link: string;
  published: string | null;
  source: string | null;
  author: string | null;
  html: string;
}

const decode = (s: string) => (s ? cheerio.load(`<p>${s}</p>`)('p').text().trim() : s);

/** RSS 2.0 <item> or Atom <entry>. */
export function parseFeed(xml: string): FeedItem[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const first = (el: ReturnType<typeof $>, sel: string) => el.find(sel).first().text().trim();
  const rss = $('item').map((_, node) => {
    const it = $(node);
    return {
      id: first(it, 'guid') || first(it, 'link'),
      title: decode(first(it, 'title')),
      link: first(it, 'link'),
      published: first(it, 'pubDate') || first(it, 'dc\\:date') || null,
      source: decode(first(it, 'source')) || null,
      author: first(it, 'dc\\:creator') || first(it, 'author') || null,
      html: it.find('content\\:encoded').first().text() || it.find('description').first().text() || '',
    };
  }).get();
  const atom = $('entry').map((_, node) => {
    const it = $(node);
    const link = it.find('link[rel="alternate"]').first().attr('href') ?? it.find('link').first().attr('href') ?? '';
    return {
      id: first(it, 'id') || link,
      title: decode(first(it, 'title')),
      link,
      published: first(it, 'published') || first(it, 'updated') || null,
      source: null,
      author: first(it, 'author > name') || null,
      html: it.find('content').first().text() || it.find('summary').first().text() || it.find('media\\:description').first().text() || '',
    };
  }).get();
  return [...rss, ...atom];
}

/** HTML fragment -> paragraphs of plain text. */
export function paragraphs(html: string): string[] {
  const $ = cheerio.load(`<div id="x">${html ?? ''}</div>`);
  const out: string[] = [];
  $('#x').find('p, li, h2, h3').each((_, el) => { const t = $(el).text().replace(/\s+/g, ' ').trim(); if (t) out.push(t); });
  if (out.length === 0) { const t = $('#x').text().replace(/\s+/g, ' ').trim(); if (t) out.push(t); }
  return out.filter((t) => !/^(read more|related:|advertisement)/i.test(t));
}

/** Article page -> paragraphs from the article body (falls back to every <p>). */
export function pageParagraphs(html: string): string[] {
  const $ = cheerio.load(html);
  const scope = $('article').first().length ? $('article').first() : $('main').first().length ? $('main').first() : $('body');
  const out: string[] = [];
  scope.find('p').each((_, el) => { const t = $(el).text().replace(/\s+/g, ' ').trim(); if (t.length > 40) out.push(t); });
  return out;
}

export interface CollectOpts {
  inbox: string;
  dry?: boolean;
  /** Ignore maxAgeDays on this run. */
  all?: boolean;
  now?: Date;
  /** Injected in tests. */
  get?: (url: string) => Promise<string>;
  pageDelayMs?: number;
}

export interface CollectResult {
  saved: number;
  skipped: number;
  failed: number;
}

export async function collectFeeds(db: Db, cfg: Config, opts: CollectOpts): Promise<CollectResult> {
  const now = opts.now ?? new Date();
  const headers = { 'User-Agent': cfg.userAgent, Accept: 'application/rss+xml,application/atom+xml,application/xml;q=0.9,text/html;q=0.8,*/*;q=0.5' };
  const get = opts.get ?? ((url: string) => getText(url, { headers }));
  const res = cfg.watchlists.map(matcher);
  const anyMatch = (text: string) => res.some((re) => re.test(text));
  const seen = db.prepare('SELECT 1 FROM collected WHERE item_id = ?');
  const mark = db.prepare('INSERT OR REPLACE INTO collected (item_id, source, title, saved, reason, seen_at) VALUES (?, ?, ?, ?, ?, ?)');
  const out: CollectResult = { saved: 0, skipped: 0, failed: 0 };

  for (const feed of cfg.feeds) {
    let items: FeedItem[];
    try {
      items = parseFeed(await get(feed.url));
    } catch (e) {
      out.failed += 1;
      log.warn(`feed ${feed.name}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    if (items.length === 0) log.warn(`feed ${feed.name}: no items parsed (is it RSS or Atom?)`);
    for (const item of items) {
      if (!item.id || !item.link || seen.get(item.id)) continue;
      try {
        if (await collectItem(feed, item)) out.saved += 1;
        else out.skipped += 1;
      } catch (e) {
        // Not marked seen: the next run tries this item again.
        out.failed += 1;
        log.warn(`item "${item.title}": ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  return out;

  async function collectItem(feed: Feed, item: FeedItem): Promise<boolean> {
    const t = Date.parse(item.published ?? '');
    if (!opts.all && Number.isFinite(t) && now.getTime() - t > cfg.maxAgeDays * 864e5) return false; // not marked: --all can still pick it up
    let paras = paragraphs(item.html);
    const quick = `${item.title}\n${paras.join('\n')}`;
    if (feed.fetchPages && paras.join(' ').length < cfg.minChars) {
      if (opts.dry) { log.info(`would fetch page: ${item.title}`); return false; }
      await sleep(opts.pageDelayMs ?? 2000);
      const page = pageParagraphs(await get(item.link));
      if (page.join(' ').length > paras.join(' ').length) paras = page;
    }
    if (!anyMatch(`${item.title}\n${paras.join('\n')}`) && !anyMatch(quick)) {
      if (!opts.dry) mark.run(item.id, feed.name, item.title, 0, 'no watchlist match', now.toISOString());
      return false;
    }
    const label = `[${item.source ?? feed.name}] ${item.title} (${paras.length} paragraphs)`;
    if (opts.dry) { log.info(`would save: ${label}`); return true; }
    writeDoc(opts.inbox, feed.collection, {
      title: item.title,
      channel: item.source ?? feed.name,
      url: item.link,
      source: 'rss',
      feed: feed.name,
      author: item.author,
      published: Number.isFinite(t) ? new Date(t).toISOString() : null,
      paragraphs: paras,
    }, item.id);
    mark.run(item.id, feed.name, item.title, 1, null, now.toISOString());
    log.info(`saved ${label}`);
    return true;
  }
}
