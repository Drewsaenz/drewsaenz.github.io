/**
 * npm run fit                                   fit v1-blend / v2-anchor from stored data (no API calls); refuses once rows exist
 * npm run snapshot:morning [-- --force]         10:00 CT: today's games (window 10:00-14:00; --force outside it logs manual rows)
 * npm run snapshot:pregame                      every 30 min: games tipping within 90 min
 * npm run snapshot:manual                       every open market, never scored
 * npm run resolve                               grade pending rows from stored games (run after `daily`)
 * npm run report                                Brier / log loss vs Kalshi and Vegas; writes reports/cbb-YYYY-MM-DD.md
 * Read-only toward Kalshi and CBBD. No orders.
 */
import fs from 'node:fs';
import path from 'node:path';
import { BudgetExceeded, Cbbd } from '../src/cbbd';
import { openDb } from '../src/db';
import { loadEnv } from '../src/env';
import { KINDS, MORNING, type Kind, inMorningWindow, resolve, scores, snapshot } from '../src/forecast';
import { log, runJob } from '../src/log';
import { gradeFacts } from '../src/model/avail';
import { fitModel } from '../src/model/fit';
import { MODEL_FILE } from '../src/model/v1';
import { DATA_DIR } from '../src/paths';
import { seasonFor } from '../src/season';

const cmd = process.argv[2];
const args = process.argv.slice(3);
const kind = (cmd === 'snapshot' ? args[0] : undefined) as Kind | undefined;

if (cmd === 'snapshot' && (!kind || !KINDS.includes(kind))) {
  console.error(`usage: tsx scripts/forecast.ts snapshot <${KINDS.join('|')}> [--force]`);
  process.exit(2);
}
// Fixed snapshot times: the morning kind is refused outside its window (nothing fetched, not a failed job).
const outside = kind === 'morning' && !inMorningWindow(new Date());
if (outside && !args.includes('--force')) {
  console.error(`snapshot:morning runs ${MORNING.label}. Nothing written. To price today's games now anyway: npm run snapshot:morning -- --force (rows are logged as manual).`);
  process.exit(2);
}
const rowKind: Kind | undefined = outside ? 'manual' : kind;

runJob(cmd === 'snapshot' ? `cbb:snapshot:${rowKind}` : `cbb:${cmd}`, async () => {
  loadEnv();
  const db = openDb();
  if (cmd === 'fit') {
    const n = db.prepare(`SELECT COUNT(*) FROM forecasts WHERE model_version IN ('v1-blend', 'v2-anchor')`).pluck().get() as number;
    if (n > 0 && !args.includes('--dry-run')) throw new Error(`${n} v1/v2 forecast rows exist; a refit is a new model_version. Use --dry-run to see the fit without writing.`);
    const now = new Date();
    const current = seasonFor(now);
    const m = fitModel(db, { pastFrom: Number(args[args.indexOf('--from') + 1]) || 2021, pastTo: current - 1, current, now, log: (s) => log.info(s) });
    console.log(JSON.stringify(m.backtest, null, 2));
    if (!args.includes('--dry-run')) {
      fs.writeFileSync(MODEL_FILE, `${JSON.stringify(m, null, 2)}\n`);
      log.info(`wrote ${path.relative(process.cwd(), MODEL_FILE)}`);
    }
    return;
  }
  if (cmd === 'snapshot') {
    if (rowKind !== kind) log.warn(`forced ${kind} run outside its window: rows are logged as manual and are not scored`);
    const api = new Cbbd();
    try {
      await snapshot(db, api, kind!, { rowKind, log: (s) => log.info(s), warn: (s) => log.warn(s) });
    } catch (e) {
      if (e instanceof BudgetExceeded) throw new Error(`${e.message}; nothing written`);
      throw e;
    }
    return;
  }
  if (cmd === 'resolve') {
    const r = resolve(db);
    log.info(`graded ${r.graded}, voided ${r.voided}, still waiting ${r.waiting}`);
    return;
  }
  if (cmd === 'report') {
    const rows = scores(db);
    const f = (x: number | null) => (x === null ? 'n/a' : x.toFixed(4));
    const lines = [
      `# CBB forecast report, ${new Date().toISOString().slice(0, 10)}`,
      '',
      'One market per game, graded rows only, voids and manual rows left out. Lower Brier is better.',
      '',
      '| Snapshot | Model | Games | Model Brier | Kalshi Brier | Polymarket Brier (games) | Vegas Brier (games) | Model log loss |',
      '|---|---|---:|---:|---:|---:|---:|---:|',
      ...rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.model.localeCompare(b.model)).map((r) => `| ${r.kind} | ${r.model} | ${r.n} | ${f(r.model_brier)} | ${f(r.kalshi_brier)} | ${f(r.poly_brier)} (${r.n_poly}) | ${f(r.vegas_brier)} (${r.n_vegas}) | ${f(r.model_ll)} |`),
    ];
    if (rows.length === 0) lines.push('', 'Nothing graded yet.');
    const graded = gradeFacts(db);
    lines.push('', '## News check', '', 'Each upcoming-game fact against the box score of the team\'s next game: how often the player played.', '');
    if (graded.length === 0) lines.push('No graded facts yet.');
    else lines.push('| Outlet | Status | Facts | Played |', '|---|---|---:|---:|', ...graded.map((g) => `| ${g.channel} | ${g.status} | ${g.n} | ${g.played} (${Math.round((100 * g.played) / g.n)}%) |`));
    const out = path.join(path.dirname(DATA_DIR), 'reports', `cbb-${new Date().toISOString().slice(0, 10)}.md`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${lines.join('\n')}\n`);
    console.log(lines.join('\n'));
    return;
  }
  throw new Error(`unknown command "${cmd}" (fit | snapshot | resolve | report)`);
});
