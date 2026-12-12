/**
 * Local app: `npm run app`, then open http://localhost:3300 (port: APP_PORT).
 *
 * Listens on 127.0.0.1 only. Reads the database for the Games, News and Health
 * tabs. The only things it can run are the fixed npm/git commands in ACTIONS,
 * the same ones cron and you run in Terminal, one at a time. It cannot place
 * orders or touch Kalshi auth (no such code exists in this project).
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import Database from 'better-sqlite3';
import { cbbApi, cbbPage, type ReadDb } from '../../../cbb-forecast-log/src/app/view';
import { openDb } from '../db';
import { loadEnv } from '../env';
import { buildFeed } from '../feed';
import { DATA_DIR, REPORTS_DIR } from '../paths';
import { currentBoardWeek, gameDetail, gamesForWeek, health, picksView, recentNews } from './data';
import { APP_HTML } from './page';
import { withHelp } from './help';

const JOBS_LOG = path.join(DATA_DIR, 'jobs.log');

const PROJECT = path.resolve(__dirname, '..', '..');
const PORT = Number(process.env.APP_PORT ?? 3300);

/** Every command the app can run. Steps run in order and stop at the first failure. */
export const ACTIONS: Record<string, { label: string; steps: [string, string[]][] }> = {
  preview: { label: 'Refresh this week\'s preview', steps: [['npm', ['run', '-s', 'ratings']], ['npm', ['run', '-s', 'snapshot:manual']], ['npm', ['run', '-s', 'tracker']]] },
  grade: { label: 'Grade finished games', steps: [['npm', ['run', '-s', 'resolve']], ['npm', ['run', '-s', 'tracker']]] },
  tracker: { label: 'Rebuild the tracker page', steps: [['npm', ['run', '-s', 'tracker']]] },
  pull: { label: 'Pull code updates', steps: [['git', ['pull', '--ff-only']]] },
};

// Basketball screen: ../cbb-forecast-log's database, opened read-only. Its views live in that project (src/app/view.ts).
const CBB_DB = process.env.CBB_DB_PATH ?? path.resolve(PROJECT, '..', 'cbb-forecast-log', 'data', 'cbb.db');
let cbb: ReadDb | null = null;
function cbbDb(): ReadDb | null {
  if (!cbb && fs.existsSync(CBB_DB)) cbb = new Database(CBB_DB, { readonly: true, fileMustExist: true }) as unknown as ReadDb;
  return cbb;
}

let running: { action: string; output: string; done: boolean; ok: boolean | null; started: string } | null = null;

function runAction(name: string): void {
  const action = ACTIONS[name];
  running = { action: name, output: '', done: false, ok: null, started: new Date().toISOString() };
  const state = running;
  const next = (i: number) => {
    if (i >= action.steps.length) {
      state.done = true;
      state.ok = true;
      return;
    }
    const [cmd, args] = action.steps[i];
    state.output += `$ ${cmd} ${args.join(' ')}\n`;
    const child = spawn(cmd, args, { cwd: PROJECT, env: process.env });
    // Mark Desk runs in data/jobs.log; the job itself appends its start/done lines (recordRun in src/log.ts).
    try {
      fs.appendFileSync(JOBS_LOG, `${new Date().toISOString()} INFO  [desk] ${name}: ${cmd} ${args.join(' ')}\n`);
    } catch {
      /* the page still shows the output */
    }
    child.stdout.on('data', (d) => (state.output += d.toString()));
    child.stderr.on('data', (d) => (state.output += d.toString()));
    child.on('error', (e) => {
      state.output += `\n${e.message}\n`;
      state.done = true;
      state.ok = false;
    });
    child.on('close', (code) => {
      if (state.done) return;
      if (code === 0) next(i + 1);
      else {
        state.output += `\nexited with code ${code}\n`;
        state.done = true;
        state.ok = false;
      }
    });
  };
  next(0);
}

/**
 * A POST may start an action only from this app's own page: the Origin's host
 * must match the Host the request was sent to (localhost, or the Mac's
 * Tailscale name when proxied by `tailscale serve`). Blocks other sites.
 */
export function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true; // not a browser cross-site request (curl, same-origin GET-like)
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Who may run actions. Requests through `tailscale serve` carry the viewer's Tailscale login
 * (Tailscale-User-Login; serve drops any copy the client sends) and X-Forwarded-For. Owner =
 * a login listed in APP_OWNERS (comma-separated, set in .env), or a direct request on the Mac
 * itself (no proxy headers). Everyone else, including people the Mac is shared with, is view-only.
 */
export function viewer(headers: http.IncomingHttpHeaders, owners: string[]): { login: string | null; owner: boolean } {
  const raw = headers['tailscale-user-login'];
  const login = typeof raw === 'string' && raw ? raw.toLowerCase() : null;
  if (login) return { login, owner: owners.includes(login) };
  const proxied = !!(headers['x-forwarded-for'] || headers['x-forwarded-host'] || headers['x-forwarded-proto']);
  return { login: null, owner: !proxied };
}

export function ownersFromEnv(value = process.env.APP_OWNERS ?? ''): string[] {
  return value.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

const FEED_FILES = new Set(['index.json', 'games.json', 'forecasts.json', 'spreads.json', 'results.json', 'facts.json']);

function check(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => execFile(cmd, args, { timeout: 3000 }, (err, stdout) => resolve(err ? null : stdout)));
}

function send(res: http.ServerResponse, status: number, body: string, type = 'application/json'): void {
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  res.end(body);
}
const json = (res: http.ServerResponse, value: unknown, status = 200) => send(res, status, JSON.stringify(value));

export function createServer(owners: string[] = ownersFromEnv()): http.Server {
  const db = openDb();
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const who = viewer(req.headers, owners);
      // Only same-origin browser requests may start an action (blocks other web pages from posting here).
      if (req.method === 'POST') {
        if (!sameOrigin(req.headers.origin, req.headers.host)) return json(res, { error: 'cross-origin request refused' }, 403);
        if (!who.owner) return json(res, { error: 'view-only: actions run only for the owner' }, 403);
      }
      if (req.method === 'GET' && url.pathname === '/api/whoami') return json(res, who);
      if (req.method === 'GET' && (url.pathname === '/api/feed' || url.pathname === '/api/feed/')) return json(res, buildFeed(db, { includePrivate: true })['index.json']);
      if (req.method === 'GET' && url.pathname.startsWith('/api/feed/')) {
        const name = url.pathname.slice('/api/feed/'.length);
        if (!FEED_FILES.has(name)) return json(res, { error: 'unknown feed file', files: [...FEED_FILES] }, 404);
        return json(res, buildFeed(db, { includePrivate: true })[name]);
      }
      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, withHelp(APP_HTML, 'cfb'), 'text/html');
      if (req.method === 'GET' && (url.pathname === '/cbb' || url.pathname === '/cbb/')) return send(res, 200, withHelp(cbbPage(), 'cbb'), 'text/html');
      if (req.method === 'GET' && url.pathname.startsWith('/cbb/api/')) {
        const c = cbbDb();
        if (!c) return json(res, { error: 'cbb-forecast-log has no database yet' }, 503);
        const out = cbbApi(c, url.pathname.slice('/cbb/api/'.length), url.searchParams);
        return out === undefined ? json(res, { error: 'unknown view' }, 404) : out === null ? json(res, { error: 'not found' }, 404) : json(res, out);
      }
      if (req.method === 'GET' && url.pathname === '/tracker') {
        const file = path.join(REPORTS_DIR, 'tracker.html');
        return fs.existsSync(file) ? send(res, 200, withHelp(fs.readFileSync(file, 'utf8'), 'cfb'), 'text/html') : send(res, 404, 'Run "Rebuild the tracker page" first.', 'text/plain');
      }
      if (req.method === 'GET' && url.pathname === '/api/games') {
        const wk = url.searchParams.get('week') ? { season: Number(url.searchParams.get('season') ?? new Date().getFullYear()), week: Number(url.searchParams.get('week')) } : currentBoardWeek(db);
        return json(res, wk ? { ...wk, games: gamesForWeek(db, wk.season, wk.week) } : { games: [] });
      }
      if (req.method === 'GET' && url.pathname === '/api/game') {
        const d = gameDetail(db, Number(url.searchParams.get('id')));
        return d ? json(res, d) : json(res, { error: 'no such game' }, 404);
      }
      if (req.method === 'GET' && url.pathname === '/api/news') {
        const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days') ?? 4)));
        return json(res, recentNews(db, { days, team: url.searchParams.get('team') || undefined, secOnly: url.searchParams.get('sec') === '1' }));
      }
      if (req.method === 'GET' && url.pathname === '/api/picks') {
        const days = Math.min(60, Math.max(1, Number(url.searchParams.get('days') ?? 7)));
        return json(res, picksView(db, days));
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        const logFile = path.join(DATA_DIR, 'jobs.log');
        const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
        const caf = await check('pgrep', ['-x', 'caffeinate']);
        const cron = await check('crontab', ['-l']);
        const cronLines = cron === null ? null : cron.split('\n').filter((l) => /npm run -s /.test(l) && !l.trim().startsWith('#')).length;
        return json(res, { ...health(db, log, caf === null ? false : caf.trim().length > 0, cronLines), actions: who.owner ? Object.fromEntries(Object.entries(ACTIONS).map(([k, v]) => [k, v.label])) : {}, viewer: who, running });
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/run/')) {
        const name = url.pathname.slice('/api/run/'.length);
        if (!ACTIONS[name]) return json(res, { error: 'unknown action' }, 404);
        if (running && !running.done) return json(res, { error: `"${ACTIONS[running.action].label}" is still running` }, 409);
        runAction(name);
        return json(res, running);
      }
      if (req.method === 'GET' && url.pathname === '/api/run') return json(res, running);
      return send(res, 404, 'not found', 'text/plain');
    } catch (e) {
      return json(res, { error: (e as Error).message }, 500);
    }
  });
}

if (require.main === module) {
  loadEnv();
  createServer().listen(PORT, '127.0.0.1', () => console.log(`cfb-forecast-log app: http://localhost:${PORT}  (Ctrl-C to stop)`));
}
