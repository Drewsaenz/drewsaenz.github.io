/**
 * npm run info                                  key check + calls left this month (1 call)
 * npm run backfill -- --season 2025 [--players]  one whole season; resumable (re-run after a budget stop)
 * npm run backfill -- --from 2021 --to 2025      several seasons in a row
 * npm run ratings:history [-- --season 2026]    daily point-in-time ratings since the season began (1 call per day)
 * npm run daily [-- --players]                  the cron job: recent/upcoming games, box scores, lines, ratings (~16 calls)
 * npm run status                                what is stored (no calls)
 *
 * Every command honours CBBD_MAX_CALLS (default 400 per run). CBB and CFB share one monthly allowance.
 */
import { BudgetExceeded, Cbbd, InfoSchema } from '../src/cbbd';
import { openDb } from '../src/db';
import { loadEnv } from '../src/env';
import { log, runJob } from '../src/log';
import { seasonFor, seasonRange, today } from '../src/season';
import { backfillSeason, daily, syncRatingHistory } from '../src/sync';

const args = process.argv.slice(3);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const cmd = process.argv[2];

async function info(api: Cbbd): Promise<void> {
  const i = InfoSchema.parse(await api.get('/info'));
  console.log(`tier ${i.tierName} (level ${i.patronLevel}); products: ${i.products.join(', ')}`);
  console.log(`calls used ${i.usedCalls ?? '?'} of ${i.monthlyLimit ?? 'unlimited'}, ${i.remainingCalls ?? '?'} left; resets ${i.resetAt}${i.sharedPool ? ' (shared with CFB)' : ''}`);
}

function summary(api: Cbbd, out: Record<string, number>): void {
  console.log(Object.entries(out).map(([k, v]) => `${k} ${v}`).join(' · '));
  console.log(`API calls this run: ${api.calls} (cache hits ${api.cacheHits})`);
}

function status(): void {
  const db = openDb();
  const q = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
  console.table(q(`SELECT season, COUNT(*) games, SUM(status = 'final') final, MIN(start_utc) first, MAX(start_utc) last,
    SUM(home_elo_start IS NOT NULL) with_elo FROM games GROUP BY season ORDER BY season`));
  console.table(q(`SELECT g.season, COUNT(DISTINCT t.game_id) box_scores, (SELECT COUNT(DISTINCT game_id) FROM lines l JOIN games x USING (game_id) WHERE x.season = g.season) games_with_lines,
    (SELECT COUNT(*) FROM game_player_stats p WHERE p.season = g.season) player_lines
    FROM games g LEFT JOIN game_team_stats t ON t.game_id = g.game_id GROUP BY g.season ORDER BY g.season`));
  console.table(q(`SELECT season, COUNT(DISTINCT date) days, MIN(date) first, MAX(date) last FROM ratings_daily GROUP BY season`));
  console.table(q(`SELECT source, season, COUNT(DISTINCT as_of) snapshots, MAX(as_of) latest FROM ratings_snapshots GROUP BY source, season ORDER BY season, source`));
  console.table(q(`SELECT 'teams' t, COUNT(*) n FROM teams UNION ALL SELECT 'team_season_stats', COUNT(*) FROM team_season_stats
    UNION ALL SELECT 'player_season_stats', COUNT(*) FROM player_season_stats UNION ALL SELECT 'rankings', COUNT(*) FROM rankings`));
}

runJob(`cbb:${cmd}`, async () => {
  loadEnv();
  if (cmd === 'status') return status();
  const api = new Cbbd(opt('max-calls') ? { maxCalls: Number(opt('max-calls')) } : {});
  const db = openDb();
  const say = (s: string) => log.info(s);
  try {
    if (cmd === 'info') return await info(api);
    if (cmd === 'backfill') {
      const one = opt('season');
      const from = Number(one ?? opt('from'));
      const to = Number(one ?? opt('to') ?? from);
      if (!from) throw new Error('give --season N, or --from N --to M (season = the year it ends: 2025-26 is 2026)');
      for (let s = from; s <= to; s++) {
        say(`season ${s} (${seasonRange(s).from}..${seasonRange(s).to})`);
        summary(api, await backfillSeason(db, api, s, { players: flag('players'), log: say }));
      }
      return;
    }
    if (cmd === 'ratings-history') {
      const season = Number(opt('season') ?? seasonFor(new Date()));
      const r = seasonRange(season);
      const end = r.to < today() ? r.to : today();
      summary(api, { ratings_history: await syncRatingHistory(db, api, season, { from: opt('from') ?? r.from, to: end }, { log: say }) });
      return;
    }
    if (cmd === 'daily') {
      summary(api, await daily(db, api, seasonFor(new Date()), { players: flag('players'), log: say }));
      return;
    }
    throw new Error(`unknown command "${cmd}" (info | backfill | ratings-history | daily | status)`);
  } catch (e) {
    if (e instanceof BudgetExceeded) {
      log.warn(`${e.message}. Everything fetched so far is saved; nothing is fetched twice. Calls this run: ${api.calls}`);
      process.exitCode = 3;
      return;
    }
    throw e;
  }
});

