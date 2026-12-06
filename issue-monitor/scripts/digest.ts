/**
 * npm run digest -- [--watchlist id] [--since 24h] [--stdout]
 * Writes reports/<watchlist>/<YYYY-MM-DD>.md for each watchlist (and prints it with --stdout).
 * The period is by publish time: --since 24h (default), 36h, 7d.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config';
import { openDb } from '../src/db';
import { factsSince, parseSpan, renderDigest } from '../src/digest';
import { arg, flag, log, runJob } from '../src/log';
import { REPORTS_DIR } from '../src/paths';

runJob('digest', async () => {
  const cfg = loadConfig();
  const db = openDb();
  const now = new Date();
  const since = new Date(now.getTime() - parseSpan(arg('since', '24h')!));
  const id = arg('watchlist');
  const lists = id ? cfg.watchlists.filter((w) => w.id === id) : cfg.watchlists;
  if (lists.length === 0) throw new Error(`no watchlist "${id}" in the config`);
  for (const w of lists) {
    const facts = factsSince(db, w.id, since.toISOString(), now.toISOString());
    const md = renderDigest(w, facts, since.toISOString(), now.toISOString());
    const dir = path.join(REPORTS_DIR, w.id);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${now.toISOString().slice(0, 10)}.md`);
    fs.writeFileSync(file, md);
    log.info(`${w.id}: ${facts.length} fact(s) -> ${file}`);
    if (flag('stdout')) console.log(`\n${md}`);
  }
});
