/**
 * X (Twitter) collector through the official API v2 recent-search endpoint: read-only, bearer token,
 * GET only. Each matching post becomes one short document in the inbox. Not a scraper: scraping x.com
 * breaks its terms and breaks often, so this needs a paid API token (X_BEARER_TOKEN) or stays off.
 *
 * NOT YET RUN AGAINST THE LIVE API (written 2026-12-06 without a token). The response parsing is
 * covered by a fixture test; verify the first real run with --dry.
 */
import { z } from 'zod';
import type { Config } from '../config';
import type { Db } from '../db';
import { writeDoc } from '../docs';
import { log } from '../log';
import { getJson } from '../util/http';
import type { CollectResult } from './rss';

const SearchSchema = z.object({
  data: z.array(z.object({ id: z.string(), text: z.string(), author_id: z.string().optional(), created_at: z.string().optional() })).default([]),
  includes: z.object({ users: z.array(z.object({ id: z.string(), username: z.string(), name: z.string().optional() })).default([]) }).default({ users: [] }),
});

export interface Post {
  id: string;
  text: string;
  username: string | null;
  name: string | null;
  created_at: string | null;
  url: string;
}

export function parseSearch(raw: unknown): Post[] {
  const r = SearchSchema.parse(raw);
  const users = new Map(r.includes.users.map((u) => [u.id, u]));
  return r.data.map((p) => {
    const u = p.author_id ? users.get(p.author_id) : undefined;
    return { id: p.id, text: p.text, username: u?.username ?? null, name: u?.name ?? null, created_at: p.created_at ?? null, url: `https://x.com/${u?.username ?? 'i'}/status/${p.id}` };
  });
}

export function searchUrl(query: string, maxResults: number): string {
  const u = new URL('https://api.x.com/2/tweets/search/recent');
  u.searchParams.set('query', query);
  u.searchParams.set('max_results', String(maxResults));
  u.searchParams.set('tweet.fields', 'created_at,author_id');
  u.searchParams.set('expansions', 'author_id');
  u.searchParams.set('user.fields', 'username,name');
  return u.toString();
}

export async function collectX(db: Db, cfg: Config, opts: { inbox: string; token: string; dry?: boolean; now?: Date; get?: (url: string) => Promise<unknown> }): Promise<CollectResult> {
  const now = opts.now ?? new Date();
  const get = opts.get ?? ((url: string) => getJson(url, { headers: { Authorization: `Bearer ${opts.token}` }, attempts: 1 }));
  const seen = db.prepare('SELECT 1 FROM collected WHERE item_id = ?');
  const mark = db.prepare('INSERT OR REPLACE INTO collected (item_id, source, title, saved, reason, seen_at) VALUES (?, ?, ?, 1, NULL, ?)');
  const out: CollectResult = { saved: 0, skipped: 0, failed: 0 };
  for (const q of cfg.x.queries) {
    let posts: Post[];
    try {
      posts = parseSearch(await get(searchUrl(q.query, cfg.x.maxResults)));
    } catch (e) {
      out.failed += 1;
      log.warn(`x query ${q.name}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    for (const p of posts) {
      const key = `x:${p.id}`;
      if (seen.get(key)) { out.skipped += 1; continue; }
      const handle = p.username ? `@${p.username}` : 'unknown account';
      const title = `${handle}: ${p.text.replace(/\s+/g, ' ').slice(0, 80)}`;
      if (opts.dry) { log.info(`would save: ${title}`); out.saved += 1; continue; }
      writeDoc(opts.inbox, q.collection, { title, channel: `${handle} (X)`, author: p.name, url: p.url, source: 'x', feed: q.name, published: p.created_at, paragraphs: p.text.split(/\n+/).map((s) => s.trim()).filter(Boolean) }, key);
      mark.run(key, q.name, title, now.toISOString());
      out.saved += 1;
    }
  }
  return out;
}
