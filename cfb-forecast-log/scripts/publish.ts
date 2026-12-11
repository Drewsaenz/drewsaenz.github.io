/**
 * npm run publish [-- --dry]
 * Renders the shareable copy of the tracker (board + results; no job log, warnings or news sources)
 * and pushes it to the site's main branch as cfb/index.html, served by GitHub Pages at
 * https://drewsaenz.github.io/cfb/. Works in its own worktree (data/pages, on origin/main), so the
 * branch you have checked out is never touched. --dry writes reports/public.html and pushes nothing.
 * Read-only on the DB; no network calls except git fetch/push.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadScoringConfig } from '../src/config';
import { openDb } from '../src/db';
import { loadEnv } from '../src/env';
import { runJob } from '../src/log';
import { DATA_DIR, REPORTS_DIR } from '../src/paths';
import { collectBoard } from '../src/board';
import { collectResults } from '../src/results';
import { collectState, latestReport, renderTracker } from '../src/tracker';

const BRANCH = 'main';
const PAGE = 'cfb/index.html';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

runJob('publish', async () => {
  loadEnv();
  const dry = process.argv.includes('--dry');
  const db = openDb();
  const scoring = loadScoringConfig();
  const state = collectState(db, new Date(), '', latestReport(REPORTS_DIR));
  const html = renderTracker(state, collectResults(db, scoring), collectBoard(db, scoring), null, { public: true });

  if (dry) {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    const out = path.join(REPORTS_DIR, 'public.html');
    fs.writeFileSync(out, html);
    console.log(`dry run: wrote ${out}; nothing pushed`);
    return;
  }

  const root = git(process.cwd(), 'rev-parse', '--show-toplevel');
  const wt = path.join(DATA_DIR, 'pages');
  git(root, 'fetch', '-q', 'origin', BRANCH);
  if (!fs.existsSync(path.join(wt, '.git'))) {
    git(root, 'worktree', 'prune');
    git(root, 'worktree', 'add', '-q', '--detach', wt, `origin/${BRANCH}`);
  } else {
    git(wt, 'reset', '-q', '--hard', `origin/${BRANCH}`);
  }
  const file = path.join(wt, PAGE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  git(wt, 'add', PAGE);
  try {
    git(wt, 'diff', '--cached', '--quiet');
    console.log('page unchanged; nothing pushed');
    return;
  } catch {
    /* there are changes */
  }
  git(wt, 'commit', '-q', '-m', `cfb: publish forecast page (${state.week ? `week ${state.week}` : 'no week'})`);
  git(wt, 'push', '-q', 'origin', `HEAD:${BRANCH}`);
  console.log(`pushed ${PAGE} to ${BRANCH}; live in a minute or two at https://drewsaenz.github.io/cfb/`);
});
