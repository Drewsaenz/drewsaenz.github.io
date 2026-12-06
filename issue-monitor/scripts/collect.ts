/**
 * Collectors. Each saves matching public items as documents under data/inbox/<collection>/.
 *   npm run collect:rss -- [--dry] [--all]     feeds in config (RSS or Atom); --all ignores maxAgeDays
 *   npm run collect:x   -- [--dry]             X API v2 recent search; needs X_BEARER_TOKEN
 * YouTube transcripts come from TranscriptGPT's channel watcher (see README).
 */
import { loadConfig } from '../src/config';
import { openDb } from '../src/db';
import { loadEnv, requireEnv } from '../src/env';
import { flag, log, runJob } from '../src/log';
import { INBOX_DIR } from '../src/paths';
import { collectFeeds } from '../src/sources/rss';
import { collectX } from '../src/sources/x';

const cmd = process.argv[2];
if (cmd !== 'rss' && cmd !== 'x') {
  console.error('usage: tsx scripts/collect.ts rss|x [--dry] [--all]');
  process.exit(2);
}

runJob(`collect:${cmd}`, async () => {
  loadEnv();
  const cfg = loadConfig();
  const db = openDb();
  const dry = flag('dry');
  let sources: number;
  let r;
  if (cmd === 'rss') {
    sources = cfg.feeds.length;
    if (sources === 0) throw new Error('no feeds in the config');
    r = await collectFeeds(db, cfg, { inbox: INBOX_DIR, dry, all: flag('all') });
  } else {
    sources = cfg.x.queries.length;
    if (sources === 0) throw new Error('no x.queries in the config');
    r = await collectX(db, cfg, { inbox: INBOX_DIR, dry, token: requireEnv('X_BEARER_TOKEN') });
  }
  log.info(`${dry ? 'dry run: ' : ''}${r.saved} saved, ${r.skipped} skipped, ${r.failed} failed`);
  if (r.failed >= sources && r.saved === 0) throw new Error('every source failed');
  if (r.failed) process.exitCode = 1;
});
