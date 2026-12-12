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
  var n=document.createElement('div');n.style.cssText='flex-basis:100%;font-size:12px;color:var(--muted)';
  n.textContent='Copy from '+new Date(${JSON.stringify(built)}).toLocaleString('en-US',{timeZone:'America/Chicago',weekday:'short',hour:'numeric',minute:'2-digit'})+' Central. Refreshed every hour.';b.appendChild(n)})})();
</script>`;

async function get(url: string): Promise<{ status: number; text: string }> {
  const r = await fetch(APP + url);
  return { status: r.status, text: await r.text() };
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
  if (tracker.status === 200) write('tracker.html', tracker.text.replace(/<meta http-equiv="refresh"[^>]*>/i, ''));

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
