/**
 * npm run share                 build data/share/: a static copy of Forecast Desk (Football and Basketball screens)
 * npm run share -- --deploy     build, then upload it to the private Cloudflare Pages site (hourly cron)
 * npm run share -- --first      create the Pages project and upload a placeholder page only, so the login can be switched on
 *                               before any data goes up
 *
 * For sharing with someone who has no access to this Mac (Nick, 2026-12-12). The site sits behind Cloudflare Access
 * (email login). It holds what Forecast Desk shows, including news facts and CBBD-derived team pages, so it must never
 * be public: --deploy first asks the site for its front page without logging in and refuses to upload unless
 * Cloudflare answers with its login redirect.
 *
 * How: reads every view from the running app (http://127.0.0.1:3300), writes each response to d/<name>.json, and adds
 * a small script to the two pages that turns their /api/... requests into those files. No actions, no Health tab.
 * Needs in .env for --deploy / --first: CLOUDFLARE_API_TOKEN (Account > Cloudflare Pages > Edit), CLOUDFLARE_ACCOUNT_ID,
 * SHARE_PROJECT (the Pages project name), SHARE_SITE (its address, https://<name>.pages.dev; needed when Cloudflare
 * added a suffix to the name).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadEnv } from '../src/env';
import { log, runJob } from '../src/log';
import { DATA_DIR } from '../src/paths';

const APP = `http://127.0.0.1:${process.env.APP_PORT ?? 3300}`;
const OUT = path.join(DATA_DIR, 'share');
const GAME_DAYS = 14; // basketball game pages: this many days back (every board date is kept)

/** /cbb/api/game?id=5 -> d/cbb_api_game_id_5.json. The page-side script below uses the same rule. */
export const fileFor = (url: string): string => `d/${url.replace(/^\//, '').replace(/[^A-Za-z0-9.-]+/g, '_')}.json`;

const SHIM = (built: string) => `<script>
(function(){var real=window.fetch;
window.fetch=function(u,o){var s=String(u);
  if(o&&o.method&&o.method!=='GET')return Promise.resolve(new Response('{"error":"view-only copy"}',{status:403,headers:{'content-type':'application/json'}}));
  if(/^\\/(cbb\\/)?api\\//.test(s)){var f='/d/'+s.replace(/^\\//,'').replace(/[^A-Za-z0-9.-]+/g,'_')+'.json';
    return real(f).then(function(r){return r.ok?r:new Response('{"error":"not in this copy"}',{status:200,headers:{'content-type':'application/json'}})})}
  return real(u,o)};
document.addEventListener('DOMContentLoaded',function(){var b=document.querySelector('.bar');if(!b)return;
  var h=document.querySelector('nav button[data-tab=health]');if(h)h.remove();
  var a=document.createElement('a');a.href='/data';a.textContent='Data for AI';a.style.cssText='font-size:13px;margin-left:8px;color:var(--muted)';
  var sp=document.querySelector('.sport');if(sp)sp.parentNode.insertBefore(a,sp.nextSibling);
  var n=document.createElement('div');n.style.cssText='flex-basis:100%;font-size:12px;color:var(--muted)';
  n.textContent='Copy from '+new Date(${JSON.stringify(built)}).toLocaleString('en-US',{timeZone:'America/Chicago',weekday:'short',hour:'numeric',minute:'2-digit'})+' Central.';b.appendChild(n)})})();
</script>`;

async function get(url: string): Promise<{ status: number; text: string }> {
  const r = await fetch(APP + url);
  return { status: r.status, text: await r.text() };
}

async function getJson(url: string): Promise<any> {
  const r = await get(url);
  return r.status === 200 ? JSON.parse(r.text) : null;
}

const ABOUT =
  'Forecast Desk snapshot: college football and college basketball win-probability forecasts logged next to Kalshi, Polymarket and Vegas, plus injury/availability news pulled from articles and show transcripts. ' +
  'Probabilities are 0 to 1. Football: each game lists snapshots (kind, time, model_version, home_prob = chance the home team wins, kalshi, poly = Polymarket, vegas, vegas_spread home-perspective so negative = home favored); main model is v5.3-fused, v3-anchor is the market baseline, v1-blend is ratings only. ' +
  'Basketball boards: model = v2-anchor (starts from the Vegas line), ratings = v1-blend (ratings only), kalshi/poly/vegas = home win probability, spread = home line. Neutral site: "home" is the team listed second. ' +
  'results = Brier scores (lower is better) for each model and market on graded games. News facts are machine-extracted from articles and transcripts and can be wrong. This is a personal research log, not betting advice.';

const kb = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1000)} KB`);
const FEED_NOTE: Record<string, string> = {
  index: 'what each football file is, the models and when each started',
  games: 'football schedule and scores',
  forecasts: 'every scheduled football forecast row this season, with Kalshi, Polymarket, Vegas and the outcome',
  spreads: 'football spread model rows',
  results: 'football Brier and log loss by model, snapshot kind and week',
  facts: 'football availability facts, last 60 days',
};
function dataPage(built: string, bundleBytes: number, feed: Array<[string, number]>): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Forecast Desk: data for AI</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:24px 16px;background:#0f1720;color:#e6edf3}a{color:#7cc4ff}h1{font-size:22px}h2{font-size:17px;margin-top:28px}
.btn{display:inline-block;background:#2f81f7;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600}li{margin:6px 0}code,pre{background:#1b2633;border-radius:6px}code{padding:1px 5px}pre{padding:12px;white-space:pre-wrap}.m{color:#9fb0c0;font-size:14px}</style></head><body>
<p><a href="/">&larr; Forecast Desk</a></p><h1>Data for AI</h1>
<p>One file with the current picture for both sports. Download it and attach it to Claude, ChatGPT or another assistant, then ask your question.</p>
<p><a class="btn" href="/data.json" download="forecast-desk.json">Download forecast-desk.json</a> <span class="m">${kb(bundleBytes)}, made ${built.slice(0, 16).replace('T', ' ')} UTC, refreshed hourly</span></p>
<p class="m">In it: this week's football games with every model, Kalshi, Polymarket and Vegas at each snapshot; football availability news from the last 4 days; football results; basketball boards for today and tomorrow; basketball news from the last 3 days; basketball results and team ratings. The file starts with a note explaining the fields.</p>
<h2>A prompt to start with</h2>
<pre>This file is a snapshot from a forecasting log (read its "about" note first). For today's games, list where the model and Kalshi differ by 4 points or more, and for each say whether any injury news in the file could explain the gap.</pre>
<h2>Full football history</h2><p class="m">Larger files, table-shaped (<code>columns</code> + <code>rows</code>). Better for code than for pasting into a chat.</p>
<ul>${feed.map(([f, n]) => `<li><a href="/feed/${f}.json" download>${f}.json</a> <span class="m">${kb(n)}: ${FEED_NOTE[f] ?? ''}</span></li>`).join('')}</ul>
<p class="m">Private: these files sit behind the same login as the site. Please don't post them publicly.</p></body></html>`;
}

async function build(): Promise<{ files: number; bytes: number }> {
  const tmp = `${OUT}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, 'd'), { recursive: true });
  let files = 0;
  let bytes = 0;
  const write = (rel: string, body: string) => {
    fs.writeFileSync(path.join(tmp, rel), body);
    files++;
    bytes += Buffer.byteLength(body);
  };
  /** Save one API view; returns its parsed JSON (null when the app has nothing for it). */
  const save = async (url: string): Promise<any> => {
    const r = await get(url);
    if (r.status !== 200) return null;
    write(fileFor(url), r.text);
    return JSON.parse(r.text);
  };
  const built = new Date().toISOString();
  const page = async (url: string, file: string) => {
    const r = await get(url);
    if (r.status !== 200) throw new Error(`${url}: HTTP ${r.status} (is Forecast Desk running? npm run app)`);
    write(file, r.text.includes('<head>') ? r.text.replace('<head>', `<head>${SHIM(built)}`) : r.text);
  };
  await page('/', 'index.html');
  await page('/cbb', 'cbb.html');
  const tracker = await get('/tracker');
  if (tracker.status === 200) write('tracker.html', tracker.text.replace(/<meta http-equiv="refresh"[^>]*>/i, '').replace(/ id="upd" data-at="[^"]*"/, ''));

  // Football
  write(fileFor('/api/whoami'), JSON.stringify({ login: null, owner: false }));
  const fb = await save('/api/games');
  for (const g of fb?.games ?? []) await save(`/api/game?id=${g.game_id ?? g.id}`);
  for (const days of [2, 4, 7]) for (const sec of [0, 1]) await save(`/api/news?days=${days}&sec=${sec}`);
  for (const days of [3, 7, 14, 30]) await save(`/api/picks?days=${days}`);

  // Basketball
  const today = await save('/cbb/api/board');
  if (today && !today.error) {
    const cutoff = new Date(Date.now() - GAME_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (let d = today.first as string | null; d && today.last && d <= today.last; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
      const b = await save(`/cbb/api/board?date=${d}`);
      if (d >= cutoff) for (const g of b?.games ?? []) await save(`/cbb/api/game?id=${g.id}`);
    }
    const teams = await save('/cbb/api/teams');
    for (const t of teams?.teams ?? []) await save(`/cbb/api/team?id=${t.id}`);
    for (const days of [1, 3, 7, 14]) await save(`/cbb/api/news?days=${days}`);
    await save('/cbb/api/results');
    await save('/cbb/api/health');
  }
  // "Data for AI": one compact file for pasting into an assistant, plus the full feed files (never public: facts.json).
  const day = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const fbGames = [];
  for (const g of fb?.games ?? []) fbGames.push((await getJson(`/api/game?id=${g.game_id ?? g.id}`)) ?? g);
  const bundle = {
    about: ABOUT,
    built_utc: built,
    football: {
      week: fb?.week ?? null,
      games: fbGames,
      availability_news_last_4_days: await getJson('/api/news?days=4&sec=0'),
      results: await getJson('/api/feed/results.json'),
    },
    basketball:
      today && !today.error
        ? {
            boards: [today, await getJson(`/cbb/api/board?date=${day(today.date, 1)}`)].filter(Boolean),
            news_last_3_days: await getJson('/cbb/api/news?days=3'),
            results: await getJson('/cbb/api/results'),
            teams: await getJson('/cbb/api/teams'),
          }
        : null,
  };
  write('data.json', JSON.stringify(bundle));
  const feedFiles: Array<[string, number]> = [];
  for (const f of ['index', 'games', 'forecasts', 'spreads', 'results', 'facts']) {
    const r = await get(`/api/feed/${f}.json`);
    if (r.status !== 200) continue;
    fs.mkdirSync(path.join(tmp, 'feed'), { recursive: true });
    write(`feed/${f}.json`, r.text);
    feedFiles.push([f, Buffer.byteLength(r.text)]);
  }
  write('data.html', dataPage(built, Buffer.byteLength(JSON.stringify(bundle)), feedFiles));
  write('robots.txt', 'User-agent: *\nDisallow: /\n');
  write('_headers', '/*\n  X-Robots-Tag: noindex, nofollow\n  Cache-Control: no-store\n');
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.renameSync(tmp, OUT);
  return { files, bytes };
}

/** True only when the site answers a logged-out request with Cloudflare's login redirect. */
export async function isLocked(site: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const r = await fetchImpl(`${site}/d/cbb_api_teams.json?check=${Date.now()}`, { redirect: 'manual', headers: { 'User-Agent': 'forecast-desk-share-check/1.0' } });
  const to = r.headers.get('location') ?? '';
  return r.status >= 300 && r.status < 400 && /cloudflareaccess\.com/.test(to);
}

function upload(dir: string, project: string): void {
  for (const k of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) if (!process.env[k]) throw new Error(`${k} is not set in .env`);
  execFileSync('npx', ['--yes', 'wrangler@4', 'pages', 'deploy', dir, `--project-name=${project}`, '--branch=main', '--commit-dirty=true'], { stdio: 'inherit', env: process.env });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  runJob('share', async () => {
    loadEnv();
    const project = process.env.SHARE_PROJECT;
    // Cloudflare may add a suffix to the address (dinner-planner -> dinner-planner-2yz.pages.dev): SHARE_SITE overrides.
    const site = (process.env.SHARE_SITE ?? `https://${project}.pages.dev`).replace(/\/+$/, '');
    if (args.includes('--first')) {
      if (!project) throw new Error('SHARE_PROJECT is not set in .env');
      const dir = path.join(DATA_DIR, 'share-placeholder');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Setting up</title><p>Setting up.</p>');
      // Create the Pages project if it is not there yet (the dashboard's Create flow now makes Workers, not Pages).
      for (const k of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) if (!process.env[k]) throw new Error(`${k} is not set in .env`);
      try {
        execFileSync('npx', ['--yes', 'wrangler@4', 'pages', 'project', 'create', project, '--production-branch=main'], { stdio: 'inherit', env: process.env });
      } catch {
        log.warn(`could not create the Pages project "${project}" (fine if it already exists); trying the upload`);
      }
      upload(dir, project);
      log.info(`placeholder is up at ${site}. Now switch on the login (see README "Private shared site"), then: npm run share -- --deploy`);
      return;
    }
    const b = await build();
    log.info(`built ${b.files} files, ${(b.bytes / 1e6).toFixed(1)} MB in data/share`);
    if (!args.includes('--deploy')) return;
    if (!project) throw new Error('SHARE_PROJECT is not set in .env');
    if (!(await isLocked(site))) throw new Error(`${site} did not answer with the Cloudflare login. Nothing uploaded: this copy holds private data and only goes to a locked site.`);
    upload(OUT, project);
    log.info(`uploaded to ${site}`);
  });
}
