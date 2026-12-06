import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CONFIG_DIR, ROOT } from './paths';

const EntitySchema = z.object({
  /** The name facts are filed under. */
  name: z.string().min(1),
  type: z.enum(['candidate', 'official', 'organization', 'bill', 'topic', 'other']).default('other'),
  /** Other ways the entity is written or said ("Lt. Gov. Patrick", "HB 2"). Matched as whole words, any case. */
  aliases: z.array(z.string().min(1)).default([]),
});

const WatchlistSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits and hyphens'),
  name: z.string().min(1),
  kind: z.enum(['race', 'issue', 'client']).default('issue'),
  /** One or two sentences telling the extractor what matters for this watchlist. */
  context: z.string().default(''),
  entities: z.array(EntitySchema).default([]),
  /** Extra phrases that make a passage relevant ("property tax"). Plain text, not regex. */
  terms: z.array(z.string().min(1)).default([]),
  /** Only read these inbox folders. Omit to read all of them. */
  collections: z.array(z.string()).optional(),
});

const FeedSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
  collection: z.string().min(1),
  /** Fetch the article page when the feed text is shorter than minChars. Default true. */
  fetchPages: z.boolean().default(true),
});

const XQuerySchema = z.object({
  name: z.string().min(1),
  /** X API v2 search query, e.g. "from:TXlege OR \"property tax\" lang:en -is:retweet". */
  query: z.string().min(1),
  collection: z.string().min(1),
});

export const ConfigSchema = z.object({
  watchlists: z.array(WatchlistSchema).min(1),
  feeds: z.array(FeedSchema).default([]),
  x: z.object({ queries: z.array(XQuerySchema).default([]), maxResults: z.number().int().min(10).max(100).default(50) }).default({ queries: [], maxResults: 50 }),
  maxAgeDays: z.number().positive().default(3),
  minChars: z.number().int().nonnegative().default(600),
  userAgent: z.string().default('issue-monitor (media monitoring; contact the operator)'),
});

export type Config = z.infer<typeof ConfigSchema>;
export type Watchlist = z.infer<typeof WatchlistSchema>;
export type Feed = z.infer<typeof FeedSchema>;
export type XQuery = z.infer<typeof XQuerySchema>;

export function parseConfig(raw: unknown): Config {
  const cfg = ConfigSchema.parse(raw);
  const ids = new Set<string>();
  for (const w of cfg.watchlists) {
    if (ids.has(w.id)) throw new Error(`duplicate watchlist id "${w.id}"`);
    ids.add(w.id);
    if (w.entities.length === 0 && w.terms.length === 0) throw new Error(`watchlist "${w.id}" has no entities and no terms, so nothing would ever match it`);
  }
  return cfg;
}

export function loadConfig(file?: string): Config {
  const p = path.resolve(ROOT, file ?? process.env.MONITOR_CONFIG ?? path.join(CONFIG_DIR, 'monitor.json'));
  if (!fs.existsSync(p)) throw new Error(`${p} not found. Copy config/monitor.example.json to config/monitor.json and edit it (it is gitignored).`);
  return parseConfig(JSON.parse(fs.readFileSync(p, 'utf8')));
}
