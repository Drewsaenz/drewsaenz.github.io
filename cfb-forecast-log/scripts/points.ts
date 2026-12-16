/**
 * Backtest of the points model (src/model/points.ts) on past seasons. Reads only: no rows, no config.
 *   npm run points:backtest -- --sport cfb|cbb [--grid]
 *
 * Walk-forward: for each day, the model is fit on that season's games from earlier days only (the day turns at 10:00
 * UTC, so no game of the same evening leaks in), then projects that day's games. Compared with the closing spread and
 * total on the same games. --grid repeats it for other priors and home advantages (trial values, nothing is saved).
 *
 * Football 2021-2025 comes from the CFBD cache (regular season), 2026 from the database plus one lines call.
 * Basketball 2021-2027 comes from the basketball database.
 */
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from '../src/db';
import { loadEnv, requireEnv } from '../src/env';
import { log, runJob } from '../src/log';
import { POINTS_SD, fitPoints, probabilities, type Final, type Sport } from '../src/model/points';
import { ROOT } from '../src/paths';
import { CfbdClient } from '../src/sources/cfbd';
import { normalCdf } from '../src/util/math';

interface Game extends Final { season: number; spread: number | null; total: number | null }
interface Pred { season: number; neutral: boolean; nth: number; hp: number; ap: number; h: number; a: number; spread: number | null; total: number | null; game: Game }

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
const rms = (xs: number[]) => Math.sqrt(mean(xs.map((x) => x * x)));
const dayOf = (iso: string) => new Date(Date.parse(iso) - 10 * 3_600_000).toISOString().slice(0, 10);
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');

async function football(): Promise<Game[]> {
  loadEnv();
  const cfbd = new CfbdClient(requireEnv('CFBD_API_KEY'));
  const out: Game[] = [];
  for (const season of [2021, 2022, 2023, 2024, 2025, 2026]) {
    const past = season < 2026;
    const lines = new Map((await cfbd.lines(season, undefined, past)).map((l) => [l.game_id, l]));
    const rated = new Set((await cfbd.sp(season, past)).keys());
    for (const g of await cfbd.games(season, { historical: past })) {
      if (!g.completed || g.home_points == null || g.away_points == null || !rated.has(g.home_team) || !rated.has(g.away_team)) continue;
      const l = lines.get(g.game_id);
      out.push({ season, game_id: g.game_id, home_team: g.home_team, away_team: g.away_team, home_points: g.home_points, away_points: g.away_points,
        neutral_site: g.neutral_site ? 1 : 0, start: g.kickoff_utc, spread: l?.spread ?? null, total: l?.total ?? null });
    }
  }
  log.info(`CFBD calls this run: ${cfbd.callCount}`);
  return out;
}

function basketball(): Game[] {
  const db = new Database(process.env.CBB_DB_PATH ?? path.resolve(ROOT, '..', 'cbb-forecast-log', 'data', 'cbb.db'), { readonly: true });
  const order = `CASE provider WHEN 'Draft Kings' THEN 0 WHEN 'Bovada' THEN 1 WHEN 'ESPN BET' THEN 2 WHEN 'consensus' THEN 3 ELSE 9 END`;
  return db.prepare(`SELECT g.season, g.game_id, g.home_team, g.away_team, g.home_points, g.away_points, g.neutral_site, g.start_utc start,
      (a.possessions + b.possessions) / 2.0 possessions,
      (SELECT spread FROM lines l WHERE l.game_id = g.game_id AND spread IS NOT NULL ORDER BY ${order} LIMIT 1) spread,
      (SELECT over_under FROM lines l WHERE l.game_id = g.game_id AND over_under IS NOT NULL ORDER BY ${order} LIMIT 1) total
    FROM games g JOIN game_team_stats a ON a.game_id = g.game_id AND a.team_id = g.home_team_id
    JOIN game_team_stats b ON b.game_id = g.game_id AND b.team_id = g.away_team_id
    WHERE g.status = 'final' AND g.home_points IS NOT NULL AND g.away_points IS NOT NULL
      AND g.home_team_id IN (SELECT team_id FROM teams) AND g.away_team_id IN (SELECT team_id FROM teams)`).all() as Game[];
}

function walk(sport: Sport, games: Game[], trial: { prior?: number; home?: number } = {}): Pred[] {
  const out: Pred[] = [];
  for (const season of new Set(games.map((g) => g.season))) {
    const gs = games.filter((g) => g.season === season);
    const days = new Map<string, Game[]>();
    for (const g of gs) days.set(dayOf(g.start), [...(days.get(dayOf(g.start)) ?? []), g]);
    for (const [day, today] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
      const project = fitPoints(sport, gs, `${day}T10:00:00Z`, trial);
      for (const g of today) {
        const p = project(g);
        if (p) out.push({ season, neutral: !!g.neutral_site, nth: Math.min(p.inputs.home.n, p.inputs.away.n), hp: g.home_points, ap: g.away_points, h: p.home, a: p.away, spread: g.spread, total: g.total, game: g });
      }
    }
  }
  return out;
}

/** Actual and projected, as margin or total, next to the book's number. */
interface Side { season: number; y: number; m: number; v: number }
const margins = (ps: Pred[]): Side[] => ps.filter((p) => p.spread !== null).map((p) => ({ season: p.season, y: p.hp - p.ap, m: p.h - p.a, v: -p.spread! }));
const totals = (ps: Pred[]): Side[] => ps.filter((p) => p.total !== null).map((p) => ({ season: p.season, y: p.hp + p.ap, m: p.h + p.a, v: p.total! }));

/** Least-squares weight on (model - book) for (actual - book): 0 = the model adds nothing to the line, 1 = use the model. */
function weight(xs: Side[]): { w: number; se: number } {
  const sxx = xs.reduce((s, x) => s + (x.m - x.v) ** 2, 0);
  const w = xs.reduce((s, x) => s + (x.m - x.v) * (x.y - x.v), 0) / sxx;
  const s2 = xs.reduce((s, x) => s + (x.y - x.v - w * (x.m - x.v)) ** 2, 0) / (xs.length - 1);
  return { w, se: Math.sqrt(s2 / sxx) };
}
function picks(xs: Side[], gap: number): string {
  let [won, lost] = [0, 0];
  for (const x of xs) {
    if (Math.abs(x.m - x.v) < gap || x.y === x.v || x.m === x.v) continue;
    if (x.m > x.v === x.y > x.v) won++; else lost++;
  }
  const n = won + lost;
  return n ? `${won}-${lost} ${((100 * won) / n).toFixed(1)}% (±${((196 * 0.5) / Math.sqrt(n)).toFixed(1)})` : 'none';
}

function report(sport: Sport, ps: Pred[]): void {
  const sd = { m: POINTS_SD[sport].margin, t: POINTS_SD[sport].total };
  const lineSd = sport === 'cfb' ? 13.5 : 10.95; // the closing line's own error, as everywhere else
  const seasons = [...new Set(ps.map((p) => p.season))].sort();
  console.log(`\n## ${sport}-points-v1, walk-forward, ${ps.length} projected games (${seasons[0]}-${seasons.at(-1)})\n`);
  console.log('| Season | Games | Team MAE | Margin MAE model / line | Total MAE model / book | Win Brier model / line |\n|---|---:|---:|---:|---:|---:|');
  const row = (name: string, xs: Pred[]) => {
    const [mg, tt] = [margins(xs), totals(xs)];
    const lined = xs.filter((p) => p.spread !== null && p.hp !== p.ap);
    const brier = (q: (p: Pred) => number) => mean(lined.map((p) => (q(p) - Number(p.hp > p.ap)) ** 2));
    console.log(`| ${name} | ${xs.length} | ${f(mean(xs.flatMap((p) => [Math.abs(p.hp - p.h), Math.abs(p.ap - p.a)])))} | ${f(mean(mg.map((x) => Math.abs(x.y - x.m))))} / ${f(mean(mg.map((x) => Math.abs(x.y - x.v))))} (${mg.length}) | ${f(mean(tt.map((x) => Math.abs(x.y - x.m))))} / ${f(mean(tt.map((x) => Math.abs(x.y - x.v))))} (${tt.length}) | ${f(brier((p) => normalCdf((p.h - p.a) / sd.m)), 4)} / ${f(brier((p) => normalCdf(-p.spread! / lineSd)), 4)} |`);
  };
  for (const s of seasons) row(String(s), ps.filter((p) => p.season === s));
  row('All', ps);
  const cuts = sport === 'cfb' ? [3, 5, 8] : [3, 8, 15];
  console.log('\nBy games already played (the lesser of the two teams):');
  cuts.forEach((c, i) => row(i + 1 < cuts.length ? `${c}-${cuts[i + 1] - 1}` : `${c}+`, ps.filter((p) => p.nth >= c && (i + 1 >= cuts.length || p.nth < cuts[i + 1]))));

  console.log('\nAgainst the book (break-even 52.4%; ± is the 95% range of a coin flip):');
  for (const [name, xs] of [['spread', margins(ps)], ['total', totals(ps)]] as const) {
    const w = weight(xs);
    // Blend weight fit on the other seasons, scored on the one left out.
    const loo = mean(seasons.flatMap((s) => { const k = weight(xs.filter((x) => x.season !== s)).w; return xs.filter((x) => x.season === s).map((x) => Math.abs(x.y - x.v - k * (x.m - x.v))); }));
    console.log(`- ${name}: all ${picks(xs, 0)} · gap 3+ ${picks(xs, 3)} · 6+ ${picks(xs, 6)} · 10+ ${picks(xs, 10)}`);
    console.log(`  10+ by season: ${seasons.map((y) => `${y} ${picks(xs.filter((x) => x.season === y), 10).replace(/ \(.*/, '')}`).join(' · ')}`);
    console.log(`  weight on the model over the book ${f(w.w, 3)} (se ${f(w.se, 3)}); blend MAE, season left out ${f(loo, 3)} vs book ${f(mean(xs.map((x) => Math.abs(x.y - x.v))), 3)}`);
  }

  console.log('\nConstants:');
  const home = ps.filter((p) => !p.neutral);
  console.log(`- home margin, actual minus projected: ${f(mean(home.map((p) => p.hp - p.ap - p.h + p.a)))} (non-neutral, ${home.length}); total, actual minus projected: ${f(mean(ps.map((p) => p.hp + p.ap - p.h - p.a)))}`);
  console.log(`- error spread (rms): margin ${f(rms(ps.map((p) => p.hp - p.ap - p.h + p.a)))} vs sd ${sd.m} used; total ${f(rms(ps.map((p) => p.hp + p.ap - p.h - p.a)))} vs sd ${sd.t} used`);
  const bin = (q: (p: Pred) => { over: number; under: number } | null, y: (p: Pred) => number) => {
    const xs = ps.flatMap((p) => { const r = q(p); const d = y(p); return r && d !== 0 ? [{ p: r.over / (r.over + r.under), y: Number(d > 0) }] : []; });
    const tail = xs.map((x) => (x.p >= 0.5 ? x : { p: 1 - x.p, y: 1 - x.y }));
    const bands = [[0.5, 0.55], [0.55, 0.6], [0.6, 0.7], [0.7, 1.01]].map(([lo, hi]) => { const b = tail.filter((x) => x.p >= lo && x.p < hi); return `${f(100 * mean(b.map((x) => x.p)), 0)}% said, ${f(100 * mean(b.map((x) => x.y)), 0)}% right (${b.length})`; });
    return `Brier ${f(mean(xs.map((x) => (x.p - x.y) ** 2)), 4)} vs 0.2500 for a coin flip · ${bands.join(' · ')}`;
  };
  const prob = (p: Pred) => probabilities(sport, { home: p.h, away: p.a, total: p.h + p.a, margin: p.h - p.a } as Parameters<typeof probabilities>[1], p.spread, p.total);
  console.log(`- cover probability: ${bin((p) => prob(p).homeCover, (p) => p.hp - p.ap + (p.spread ?? 0))}`);
  console.log(`- over probability: ${bin((p) => prob(p).total, (p) => p.hp + p.ap - (p.total ?? 0))}`);
}

runJob('points:backtest', async () => {
  const sport = (arg('sport') ?? 'cfb') as Sport;
  if (sport !== 'cfb' && sport !== 'cbb') throw new Error('--sport cfb or cbb');
  const games = sport === 'cfb' ? await football() : basketball();
  log.info(`${games.length} finished games, ${new Set(games.map((g) => g.season)).size} seasons`);
  report(sport, walk(sport, games));
  if (!process.argv.includes('--grid')) return;
  console.log('\nOther constants (same games for every row):\n\n| Prior games | Home points | Margin MAE | Total MAE | Margin rms | Total rms |\n|---:|---:|---:|---:|---:|---:|');
  const [priors, homes] = sport === 'cfb' ? [[1, 2, 3, 4, 6, 9], [2, 2.5, 3]] : [[2, 3, 5, 7, 10], [2.5, 3, 3.5]];
  const base = sport === 'cfb' ? { prior: 3, home: 2.5 } : { prior: 5, home: 3 };
  for (const t of [...priors.map((prior) => ({ ...base, prior })), ...homes.filter((h) => h !== base.home).map((home) => ({ ...base, home }))]) {
    const ps = walk(sport, games, t);
    const [m, tt] = [ps.map((p) => p.hp - p.ap - p.h + p.a), ps.map((p) => p.hp + p.ap - p.h - p.a)];
    console.log(`| ${t.prior} | ${t.home} | ${f(mean(m.map(Math.abs)), 3)} | ${f(mean(tt.map(Math.abs)), 3)} | ${f(rms(m), 3)} | ${f(rms(tt), 3)} |`);
  }
});
