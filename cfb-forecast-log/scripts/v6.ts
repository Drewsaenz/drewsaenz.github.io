/**
 * v6-fused CLI.
 *   npm run v6:fit [-- --dry-run] [--diff]   fit the blend weights on this project's graded rows and write config/model-v6.json
 *                                   (--dry-run writes nothing and also runs once v6 rows exist; --diff lists the rows that
 *                                   separate v6 from v5.3's weights on its own layer)
 *   npm run v6:check                this week's games: v6 next to v1, Vegas and Kalshi, with the injury term
 *
 * fit, step by step:
 *  1. Rows: graded v1-blend forecasts from every scheduled snapshot (Tuesday,
 *     report, Friday, pregame; not manual, not voided) that had a Vegas line
 *     and a Kalshi quote. One ticker per game (the alphabetically first, as the
 *     report scores it); the mirror ticker's v1 is folded in (symmetricV1).
 *  2. A game's snapshots share a total weight of 1. v5's fit used both tickers
 *     and two snapshots per game at full weight, so each game counted about
 *     three times and the prior was a third as strong as intended.
 *  3. Each row's injury term is the v4.4 layer through the fresh-news filter as
 *     of that snapshot time (facts published later are not used), with QB weeks
 *     missed counted as of that game's week, faded by hours to kickoff.
 *  4. Ridge logistic regression toward the config priors, no intercept. The
 *     injury weight stays at its prior until min_injury_rows games carry one.
 *  5. Leave-one-week-out Brier next to Kalshi, Vegas, v1, the priors alone and
 *     v5.3's weights on the same inputs; then per snapshot kind, next to the
 *     v5.3 rows actually logged for the same games.
 *  6. Writes coefs, fitted_at and a fit summary. Refuses once v6 rows exist.
 *
 * Hindsight in the replay: players are weighed by today's season stats and
 * today's starters, and facts extracted late or renamed since are read as they
 * are stored now. The facts' timestamps are as of each snapshot.
 */
import { writeConfig } from '../src/config';
import { openDb, type Db } from '../src/db';
import { log, runJob } from '../src/log';
import { seasonContext } from '../src/jobs/context';
import { replayClock } from '../src/research';
import { startersFromAttempts, type Starter } from '../src/model/v2';
import { loadModelV4Config, nameMatcher, weeksMissed, type ModelV4Config, type TeamAdjustment } from '../src/model/v4';
import { adjustmentFor, describe, loadV4Inputs, type V4Inputs } from '../src/model/v4-inputs';
import { MODEL_V6_FILE, brierOf, fitRidgeLogistic, injuryWeight, loadModelV5Config, predictV5, symmetricV1, v5Features, dot, type V5Sample } from '../src/model/v5';
import { freshAdjustment } from '../src/model/v51';
import type { CfbdClient } from '../src/sources/cfbd';
import { sigmoid } from '../src/util/math';

const cmd = process.argv[2];
const dryRun = process.argv.includes('--dry-run');
const HOUR = 3_600_000;
const KINDS = ['tuesday', 'report', 'friday', 'pregame'];

interface LoggedRow {
  game_id: number;
  ticker: string;
  snapshot_kind: string;
  snapshot_utc: string;
  my_prob: number;
  market_mid: number | null;
  vegas_prob: number | null;
  outcome: 0 | 1 | null;
  yes_team: string;
  home_team: string;
  away_team: string;
  kickoff_utc: string;
  season: number;
  week: number;
}

/** The fresh-news adjustment of one injury layer for any team at any past snapshot, with that week's QB history. */
type Fresh = ReturnType<typeof freshAdjustment>;
function freshLayer(db: Db, cfbd: CfbdClient, cfg: ModelV4Config, season: number, starters: Map<string, Starter>) {
  const inputsByWeek = new Map<number, V4Inputs>();
  const cache = new Map<string, Fresh>();
  return {
    async prepare(weeks: Iterable<number>) {
      for (const w of new Set(weeks)) if (!inputsByWeek.has(w)) inputsByWeek.set(w, await loadV4Inputs(cfbd, cfg, season, w));
    },
    at(team: string, atIso: string, week: number): Fresh {
      const k = `${team}|${atIso}`;
      if (!cache.has(k)) {
        const inputs = inputsByWeek.get(week)!;
        const st = starters.get(team);
        const base = adjustmentFor(db, cfg, inputs, starters, team, atIso);
        cache.set(k, freshAdjustment(db, cfg, base, atIso, st ? weeksMissed(inputs.weekly, team, st.player, nameMatcher(cfg)) : 0));
      }
      return cache.get(k)!;
    },
    all: () => [...cache.values()],
  };
}

const f4 = (x: number | null | undefined) => (x === null || x === undefined || Number.isNaN(x) ? '   n/a' : x.toFixed(4));
const brier = (xs: { p: number; y: number; w?: number }[]) => {
  const n = xs.reduce((a, x) => a + (x.w ?? 1), 0);
  return n ? xs.reduce((a, x) => a + (x.w ?? 1) * (x.p - x.y) ** 2, 0) / n : NaN;
};

if (cmd === 'fit') {
  runJob('v6:fit', async () => {
    const cfg = loadModelV5Config(MODEL_V6_FILE);
    if (!cfg.symmetric) throw new Error(`config/${MODEL_V6_FILE} must set "symmetric": true`);
    const v44 = loadModelV4Config('model-v4.4.json');
    if (cfg.injury_model_version !== v44.model_version) throw new Error(`${MODEL_V6_FILE} expects injury model ${cfg.injury_model_version} but model-v4.4.json is ${v44.model_version}`);
    const v43 = loadModelV4Config('model-v4.3.json');
    const v53 = loadModelV5Config('model-v5.3.json');
    const db = openDb();
    const existing = (db.prepare(`SELECT COUNT(*) AS n FROM forecasts WHERE model_version = ? AND snapshot_kind <> 'manual'`).get(cfg.model_version) as { n: number }).n;
    if (existing > 0 && !dryRun) throw new Error(`${existing} ${cfg.model_version} rows already logged; a refit is a new model_version, not an edit of ${MODEL_V6_FILE}`);

    const all = db
      .prepare(
        `SELECT f.game_id, f.ticker, f.snapshot_kind, f.snapshot_utc, f.my_prob, f.market_mid, f.vegas_prob, f.outcome,
                m.yes_team, g.home_team, g.away_team, g.kickoff_utc, g.season, g.week
           FROM forecasts f JOIN markets m ON m.ticker = f.ticker JOIN games g ON g.game_id = f.game_id
           LEFT JOIN forecast_voids v ON v.forecast_id = f.id
          WHERE f.model_version = ? AND f.snapshot_kind IN (${KINDS.map(() => '?').join(',')}) AND f.outcome IS NOT NULL
            AND f.vegas_prob IS NOT NULL AND f.market_mid IS NOT NULL AND v.forecast_id IS NULL
          ORDER BY f.snapshot_utc, f.ticker`,
      )
      .all(cfg.base_model_version, ...KINDS) as LoggedRow[];
    // One ticker per game and snapshot kind (the alphabetically first); its mirror only lends its v1.
    const pairs = new Map<string, LoggedRow[]>();
    for (const r of all) pairs.set(`${r.game_id}|${r.snapshot_kind}`, [...(pairs.get(`${r.game_id}|${r.snapshot_kind}`) ?? []), r]);
    const rows = [...pairs.values()].map((p) => ({ r: p[0], mirror: p.find((x) => x.yes_team !== p[0].yes_team) ?? null }));
    const perGame = new Map<number, number>();
    for (const { r } of rows) perGame.set(r.game_id, (perGame.get(r.game_id) ?? 0) + 1);
    if (perGame.size < 50) throw new Error(`only ${perGame.size} graded games with a line; need at least 50 to fit`);
    log.info(`${rows.length} snapshot rows of ${perGame.size} games across ${new Set(rows.map(({ r }) => `${r.season}-${r.week}`)).size} week(s) (${all.length} logged rows before taking one ticker per game)`);

    const { cfbd, season } = await seasonContext();
    const starters = startersFromAttempts(await cfbd.passAttempts(season), v44.qb.min_starter_share);
    const layer = freshLayer(db, cfbd, v44, season, starters);
    const old = freshLayer(db, cfbd, v43, season, starters);
    const cutoff = replayClock(db);
    const weeks = rows.filter(({ r }) => r.season === season).map(({ r }) => r.week);
    await layer.prepare(weeks);
    await old.prepare(weeks);

    type S = V5Sample & { r: LoggedRow; injury: number; injuryOld: number; fOld: number[] };
    const samples: S[] = [];
    for (const { r, mirror } of rows) {
      if (r.season !== season) continue;
      const opp = r.yes_team === r.home_team ? r.away_team : r.home_team;
      cutoff(r.snapshot_utc);
      const injury = layer.at(opp, r.snapshot_utc, r.week).points - layer.at(r.yes_team, r.snapshot_utc, r.week).points;
      const injuryOld = old.at(opp, r.snapshot_utc, r.week).points - old.at(r.yes_team, r.snapshot_utc, r.week).points;
      const hours = (Date.parse(r.kickoff_utc) - Date.parse(r.snapshot_utc)) / HOUR;
      const f = v5Features(cfg, { p1: symmetricV1(r.my_prob, mirror?.my_prob ?? null), pVegas: r.vegas_prob, injuryPoints: injury, hoursToKickoff: hours });
      const fOld = v5Features(v53, { p1: r.my_prob, pVegas: r.vegas_prob, injuryPoints: injuryOld, hoursToKickoff: hours });
      if (!f || !fOld) continue;
      samples.push({ f, fOld, y: r.outcome!, group: `${r.season}-${String(r.week).padStart(2, '0')}`, w: 1 / perGame.get(r.game_id)!, r, injury, injuryOld });
    }

    // What the two layers put in front of the model over the season.
    const layerStats = (xs: TeamAdjustment[]) => {
      const moved = xs.filter((a) => a.points > 0.05);
      const pts = moved.reduce((n, a) => n + a.points, 0);
      const coach = moved.reduce((n, a) => n + a.coachPoints, 0);
      return { teamSnapshots: xs.length, withPoints: moved.length, points: pts, coachPoints: coach, coachShare: pts ? coach / pts : 0 };
    };
    const [sNew, sOld] = [layerStats(layer.all()), layerStats(old.all())];
    console.log(`\ninjury layer after the fresh-news filter, ${sNew.teamSnapshots} team-snapshots replayed`);
    console.log(`  v4.3 (under v5.3): ${sOld.withPoints} with points, ${sOld.points.toFixed(1)} pts in all, ${sOld.coachPoints.toFixed(1)} from coaching changes (${(sOld.coachShare * 100).toFixed(0)}%)`);
    console.log(`  v4.4 (under v6):   ${sNew.withPoints} with points, ${sNew.points.toFixed(1)} pts in all, ${sNew.coachPoints.toFixed(1)} from coaching changes (${(sNew.coachShare * 100).toFixed(0)}%)`);

    const prior = [0, cfg.priors.a, cfg.priors.b, cfg.priors.c];
    const injuryGames = new Set(samples.filter((s) => Math.abs(s.f[3]) > 0.05).map((s) => s.r.game_id)).size;
    const holdC = injuryGames < cfg.min_injury_rows;
    const fixed = holdC ? [0, 3] : [0]; // no intercept: the two sides of a game must sum to 1
    const fitted = fitRidgeLogistic(samples, prior, cfg.prior_weight, { fixed });
    const unpenalised = fitRidgeLogistic(samples, prior, 1e-6, { fixed });
    const freeC = fitRidgeLogistic(samples, prior, cfg.prior_weight, { fixed: [0] });

    // Leave-one-week-out predictions.
    const oof = new Map<S, number>();
    for (const g of new Set(samples.map((s) => s.group))) {
      const train = samples.filter((s) => s.group !== g);
      if (train.length < 20) continue;
      const w = fitRidgeLogistic(train, prior, cfg.prior_weight, { fixed });
      for (const s of samples.filter((x) => x.group === g)) oof.set(s, sigmoid(dot(w, s.f)));
    }
    const k53 = [v53.coefs!.a0, v53.coefs!.a, v53.coefs!.b, v53.coefs!.c];
    const scored = samples.filter((s) => oof.has(s));
    const col = (p: (s: S) => number, xs = scored) => brier(xs.map((s) => ({ p: p(s), y: s.y, w: s.w })));
    const scores = {
      v6_cv_leave_one_week_out: col((s) => oof.get(s)!),
      v6_in_sample: brierOf(samples, fitted),
      priors_only: col((s) => sigmoid(dot(prior, s.f))),
      v53_weights_and_layer_replayed: col((s) => sigmoid(dot(k53, s.fOld))),
      kalshi: col((s) => s.r.market_mid!),
      vegas: col((s) => s.r.vegas_prob!),
      v1: col((s) => s.r.my_prob),
    };
    // Does the injury term earn its place? The rows that carry one, with and without it.
    const carrying = scored.filter((s) => Math.abs(s.f[3]) > 0.05);
    const noInjury = [fitted[0], fitted[1], fitted[2], 0];
    const injuryRead = {
      rows: carrying.length,
      games: new Set(carrying.map((s) => s.r.game_id)).size,
      v6_cv: col((s) => oof.get(s)!, carrying),
      v6_without_injury_term: col((s) => sigmoid(dot(noInjury, s.f)), carrying),
      v53_weights_and_layer_replayed: col((s) => sigmoid(dot(k53, s.fOld)), carrying),
      kalshi: col((s) => s.r.market_mid!, carrying),
      vegas: col((s) => s.r.vegas_prob!, carrying),
    };

    console.log(`\nfit on ${samples.length} rows of ${new Set(samples.map((s) => s.r.game_id)).size} games (each game weighs 1), ${new Set(scored.map((s) => s.group)).size} week(s) held out in turn\n`);
    console.log(`              a(vegas)  b(v1/temper)  c(injury/pt)`);
    const line = (v: number[]) => v.slice(1).map((x) => x.toFixed(4).padStart(10)).join('  ');
    console.log(`prior       ${line(prior)}`);
    console.log(`fitted      ${line(fitted)}   (ridge toward prior, weight ${cfg.prior_weight}${holdC ? `; c held at prior: ${injuryGames} games carry an injury term, need ${cfg.min_injury_rows}` : ''})`);
    console.log(`unpenalised ${line(unpenalised)}   (what the data alone says; noisy)`);
    if (holdC) console.log(`c if freed  ${line(freeC)}   (not used)`);
    console.log(`v5.3        ${line(k53)}   (intercept ${k53[0].toFixed(4)})`);
    console.log(`\nBrier, every game weighing 1 (lower is better)`);
    for (const [k, v] of Object.entries(scores)) console.log(`  ${k.padEnd(32)} ${f4(v)}`);
    console.log(`\nthe ${injuryRead.rows} rows (${injuryRead.games} games) that carry an injury term`);
    for (const [k, v] of Object.entries(injuryRead).slice(2)) console.log(`  ${k.padEnd(32)} ${f4(v)}`);

    // Per snapshot kind, unweighted, and against the v5.3 rows actually logged for the same games.
    const logged = db.prepare(`SELECT game_id, ticker, snapshot_kind, model_version, my_prob FROM forecasts WHERE model_version IN ('v5.3-fused', 'v5.1-fused') AND snapshot_kind <> 'manual'`).all() as {
      game_id: number; ticker: string; snapshot_kind: string; model_version: string; my_prob: number;
    }[];
    const loggedAt = new Map(logged.map((l) => [`${l.model_version}|${l.game_id}|${l.ticker}|${l.snapshot_kind}`, l.my_prob]));
    const byKind: Record<string, Record<string, number>> = {};
    console.log(`\nper snapshot kind (one row per game; v6 is out of fold)`);
    console.log(`  kind       games   v6      priors  Kalshi  Vegas  | games  v6      v5.3 logged  Kalshi  v5.3 replayed | games  v6      v5.1 logged  Kalshi`);
    for (const kind of KINDS) {
      const xs = scored.filter((s) => s.r.snapshot_kind === kind);
      if (xs.length === 0) continue;
      const un = (p: (s: S) => number, ys = xs) => brier(ys.map((s) => ({ p: p(s), y: s.y })));
      const sub = (model: string) => xs.filter((s) => loggedAt.has(`${model}|${s.r.game_id}|${s.r.ticker}|${kind}`));
      const [x53, x51] = [sub('v5.3-fused'), sub('v5.1-fused')];
      const cell = (model: string, ys: S[]) => `${String(ys.length).padStart(5)}  ${f4(un((s) => oof.get(s)!, ys))}  ${f4(un((s) => loggedAt.get(`${model}|${s.r.game_id}|${s.r.ticker}|${kind}`)!, ys)).padStart(11)}  ${f4(un((s) => s.r.market_mid!, ys))}`;
      console.log(`  ${kind.padEnd(9)} ${String(xs.length).padStart(6)}  ${f4(un((s) => oof.get(s)!))}  ${f4(un((s) => sigmoid(dot(prior, s.f))))}  ${f4(un((s) => s.r.market_mid!))}  ${f4(un((s) => s.r.vegas_prob!))} | ${cell('v5.3-fused', x53)}  ${f4(un((s) => sigmoid(dot(k53, s.fOld)), x53)).padStart(13)} | ${cell('v5.1-fused', x51)}`);
      byKind[kind] = { games: xs.length, v6_cv: un((s) => oof.get(s)!), kalshi: un((s) => s.r.market_mid!), vegas: un((s) => s.r.vegas_prob!), games_with_v53: x53.length, v6_cv_on_v53_games: un((s) => oof.get(s)!, x53), v53_logged: un((s) => loggedAt.get(`v5.3-fused|${s.r.game_id}|${s.r.ticker}|${kind}`)!, x53), kalshi_on_v53_games: un((s) => s.r.market_mid!, x53) };
    }

    // Where the two layers disagree most, for a sanity read.
    const moved = scored.filter((s) => s.r.snapshot_kind !== 'pregame' && Math.abs(s.injury - s.injuryOld) >= 1).sort((a, b) => Math.abs(b.injury - b.injuryOld) - Math.abs(a.injury - a.injuryOld));
    console.log(`\n${moved.length} non-pregame row(s) where the layers differ by a point or more; the largest:`);
    for (const s of moved.slice(0, 12)) {
      const opp = s.r.yes_team === s.r.home_team ? s.r.away_team : s.r.home_team;
      console.log(`  wk ${s.r.week} ${s.r.snapshot_kind} ${s.r.yes_team} vs ${opp}: v4.3 ${s.injuryOld.toFixed(1)}, v4.4 ${s.injury.toFixed(1)} | ${describe(layer.at(s.r.yes_team, s.r.snapshot_utc, s.r.week), 3)} | ${describe(layer.at(opp, s.r.snapshot_utc, s.r.week), 3)}`);
    }

    if (process.argv.includes('--diff')) {
      // Which rows separate the two layers: weighted Brier of v6 minus v5.3's weights on the old layer.
      const d = scored.map((s) => ({ s, d: s.w! * ((oof.get(s)! - s.y) ** 2 - (sigmoid(dot(k53, s.fOld)) - s.y) ** 2) })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
      const tot = d.reduce((n, x) => n + x.d, 0);
      console.log(`\nv6 minus v5.3-replayed, summed weighted squared error: ${tot.toFixed(4)} over ${perGame.size} games; the largest rows:`);
      for (const { s, d: dd } of d.slice(0, 24)) {
        const opp = s.r.yes_team === s.r.home_team ? s.r.away_team : s.r.home_team;
        console.log(`  ${dd >= 0 ? '+' : ''}${dd.toFixed(4)} wk ${s.r.week} ${s.r.snapshot_kind.padEnd(7)} ${s.r.yes_team} vs ${opp} (${s.y ? 'won' : 'lost'}): v6 ${oof.get(s)!.toFixed(3)} old ${sigmoid(dot(k53, s.fOld)).toFixed(3)} Kalshi ${s.r.market_mid!.toFixed(3)} | injury new ${s.injury.toFixed(1)} old ${s.injuryOld.toFixed(1)}`);
      }
      const noInj = d.filter((x) => Math.abs(x.s.injury) < 0.05 && Math.abs(x.s.injuryOld) < 0.05).reduce((n, x) => n + x.d, 0);
      console.log(`  of which rows with no injury term in either layer (weights only): ${noInj.toFixed(4)}`);
    }
    log.info(`${injuryGames} of ${perGame.size} games carried a non-zero injury term${holdC ? ' (injury weight held at its prior)' : ''}`);
    if (dryRun) {
      log.info('dry run: nothing written');
      return;
    }
    const next = {
      ...cfg,
      fitted_at: new Date().toISOString(),
      coefs: { a0: 0, a: fitted[1], b: fitted[2], c: fitted[3] },
      fit_summary: {
        rows: samples.length,
        games: new Set(samples.map((s) => s.r.game_id)).size,
        weeks: [...new Set(samples.map((s) => s.group))].sort(),
        games_with_injury_term: injuryGames,
        injury_weight_held_at_prior: holdC,
        unpenalised: { a: unpenalised[1], b: unpenalised[2], c: unpenalised[3] },
        injury_weight_if_freed: freeC[3],
        scores,
        rows_with_injury_term: injuryRead,
        by_kind: byKind,
        layer: { v43: sOld, v44: sNew },
        note: 'One ticker per game, every scheduled snapshot, each game weighing 1. Injury term as of each snapshot (facts), weighed by today\'s season stats and starters (slight hindsight).',
      },
    };
    writeConfig(MODEL_V6_FILE, next);
    log.info(`wrote config/${MODEL_V6_FILE}; the next snapshot logs ${cfg.model_version}`);
  });
} else if (cmd === 'check') {
  runJob('v6:check', async () => {
    const cfg = loadModelV5Config(MODEL_V6_FILE);
    const v44 = loadModelV4Config('model-v4.4.json');
    const db = openDb();
    const { cfbd, season, week } = await seasonContext();
    const latest = db.prepare(`SELECT MAX(snapshot_utc) AS s FROM forecasts WHERE snapshot_kind IN ('tuesday','report','friday','manual')`).get() as { s: string | null };
    if (!latest.s) throw new Error('no snapshot yet');
    const rows = db
      .prepare(
        `SELECT f.game_id, f.ticker, f.snapshot_kind, f.snapshot_utc, f.my_prob, f.market_mid, f.vegas_prob, f.outcome,
                m.yes_team, g.home_team, g.away_team, g.kickoff_utc, g.season, g.week
           FROM forecasts f JOIN markets m ON m.ticker = f.ticker JOIN games g ON g.game_id = f.game_id
          WHERE f.snapshot_utc = ? AND f.model_version = ? AND g.week = ? AND g.kickoff_utc > ?
          ORDER BY g.kickoff_utc`,
      )
      .all(latest.s, cfg.base_model_version, week, new Date().toISOString()) as LoggedRow[];
    const starters = startersFromAttempts(await cfbd.passAttempts(season), v44.qb.min_starter_share);
    const layer = freshLayer(db, cfbd, v44, season, starters);
    await layer.prepare([week]);
    const now = new Date().toISOString();
    const pct = (x: number | null) => (x === null ? ' n/a' : `${(x * 100).toFixed(0).padStart(3)}%`);
    console.log(`v6 for week ${week} (v1 and prices from the ${latest.s} snapshot; facts as of now${cfg.coefs ? '' : '; PRIORS ONLY, not fitted yet'})\n`);
    for (const r of rows.filter((x) => x.yes_team === x.home_team)) {
      const mirror = rows.find((x) => x.game_id === r.game_id && x.yes_team !== r.yes_team) ?? null;
      const [home, away] = [layer.at(r.home_team, now, week), layer.at(r.away_team, now, week)];
      const injury = away.points - home.points;
      const h = (Date.parse(r.kickoff_utc) - Date.now()) / HOUR;
      const p6 = predictV5(cfg, { p1: symmetricV1(r.my_prob, mirror?.my_prob ?? null), pVegas: r.vegas_prob, injuryPoints: injury, hoursToKickoff: h });
      console.log(`${r.away_team} at ${r.home_team}: home v1 ${pct(r.my_prob)}  v6 ${pct(p6)}  Vegas ${pct(r.vegas_prob)}  Kalshi ${pct(r.market_mid)}  injury ${injury >= 0 ? '+' : ''}${injury.toFixed(1)} pts x ${injuryWeight(cfg, h).toFixed(2)}`);
      for (const a of [home, away]) if (a.points > 0.05 || a.dropped.length) console.log(`    ${describe(a)}${a.dropped.length ? `; already priced, dropped: ${a.dropped.map((i) => i.player).join(', ')}` : ''}`);
    }
  });
} else {
  console.error('usage: tsx scripts/v6.ts <fit|check> [--dry-run]');
  process.exit(2);
}
