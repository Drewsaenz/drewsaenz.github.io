/**
 * npm run avail:check [-- --date YYYY-MM-DD] [--all]   games on a Central date (default today) where v3/v4 move off v1/v2,
 *                                                      with every player, status, outlets and points. Writes nothing.
 * npm run news:grade                                    each upcoming-game fact vs the next box score, by outlet.
 */
import { openDb } from '../src/db';
import { central } from '../src/forecast';
import { log, runJob } from '../src/log';
import { edgePoints, gradeFacts, loadAvail, teamAvail } from '../src/model/avail';
import { seasonFor } from '../src/season';

const cmd = process.argv[2];
const args = process.argv.slice(3);
const val = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);

runJob(`cbb:${cmd}`, async () => {
  const db = openDb();
  if (cmd === 'check') {
    const cfg = loadAvail();
    const now = new Date();
    const date = val('--date') ?? central(now).date;
    const season = seasonFor(now);
    const games = (db.prepare(`SELECT game_id, start_utc, home_team_id, home_team, away_team_id, away_team FROM games WHERE season = ? AND status = 'scheduled' AND start_utc > ? ORDER BY start_utc`).all(season, now.toISOString()) as { game_id: number; start_utc: string; home_team_id: number; home_team: string; away_team_id: number; away_team: string }[]).filter((g) => central(new Date(g.start_utc)).date === date);
    let moved = 0;
    for (const g of games) {
      const at = now.toISOString();
      const h = teamAvail(db, cfg, season, g.home_team_id, at);
      const a = teamAvail(db, cfg, season, g.away_team_id, at);
      const v3 = edgePoints(cfg.beta_v3, cfg.team_cap, h.lost, a.lost);
      const v4 = edgePoints(cfg.beta_v4, cfg.team_cap, h.fresh, a.fresh);
      if (!args.includes('--all') && h.items.length + a.items.length === 0) continue;
      moved++;
      console.log(`\n${g.away_team} @ ${g.home_team} (${g.start_utc.slice(11, 16)} UTC): home edge v3 ${v3 >= 0 ? '+' : ''}${v3.toFixed(2)} pts, v4 ${v4 >= 0 ? '+' : ''}${v4.toFixed(2)} pts${h.regulars === null || a.regulars === null ? ' (a team has under 4 box scores: no regulars)' : ''}`);
      for (const [team, t] of [[g.home_team, h], [g.away_team, a]] as const)
        for (const i of t.items) console.log(`  ${team}: ${i.name} ${i.status} (share ${i.share.toFixed(2)} x ${i.weight}${i.fresh ? ', fresh' : ', missed last game'}) via ${i.basis === 'official' ? 'official report' : i.outlets.join(', ')}`);
    }
    log.info(`${games.length} games on ${date}; ${moved} with availability news`);
    return;
  }
  if (cmd === 'grade') {
    console.table(gradeFacts(db).map((g) => ({ ...g, played_pct: Math.round((100 * g.played) / g.n) })));
    return;
  }
  throw new Error(`unknown command "${cmd}" (check | grade)`);
});
