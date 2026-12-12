/**
 * `npm run fit`: fit model v1-blend and v2-anchor (src/model/v1.ts) from stored data, with out-of-sample checks.
 * No API calls. Refuses once forecast rows exist for either version (a refit is a new model_version).
 */
import type { Db } from '../db';
import { type GameRow, NetRatings, d1Finals, spreadFor } from './data';
import { brier, clamp, fitLogistic, logLoss, logit, type Sample, sigmoid, spreadToHomeProb } from './math';
import type { Model } from './v1';

const h = (g: GameRow) => (g.neutral_site ? 0 : 1); // home perspective: home team is the "yes" side
const won = (g: GameRow): 0 | 1 => (g.home_points! > g.away_points! ? 1 : 0);

function score(ps: { p: number; y: number }[]) {
  const n = ps.length;
  return { n, brier: +(ps.reduce((a, x) => a + brier(x.p, x.y), 0) / n).toFixed(4), log_loss: +(ps.reduce((a, x) => a + logLoss(x.p, x.y), 0) / n).toFixed(4) };
}

export function fitModel(db: Db, opts: { pastFrom: number; pastTo: number; current: number; now: Date; log: (s: string) => void }): Model {
  const { pastFrom, pastTo, current, log } = opts;
  const past = d1Finals(db, pastFrom, pastTo).filter((g) => g.home_elo_start !== null && g.away_elo_start !== null);
  if (past.length < 1000) throw new Error(`only ${past.length} past Division I games with Elo; backfill ${pastFrom}-${pastTo} first`);
  const eloSample = (g: GameRow): Sample => ({ x: [g.home_elo_start! - g.away_elo_start!, h(g)], y: won(g) });

  // ---- Elo: leave-one-season-out for the check, all seasons for the coefficients ----
  const seasons = [...new Set(past.map((g) => g.season))].sort();
  const eloOof = new Map<number, number>(); // game_id -> out-of-fold P(home)
  for (const s of seasons) {
    const f = fitLogistic(past.filter((g) => g.season !== s).map(eloSample));
    for (const g of past.filter((x) => x.season === s)) eloOof.set(g.game_id, sigmoid(f.b[0] * (g.home_elo_start! - g.away_elo_start!) + f.b[1] * h(g)));
  }
  const elo = fitLogistic(past.map(eloSample));
  log(`elo: b_diff ${elo.b[0].toFixed(5)} b_home ${elo.b[1].toFixed(4)} on ${past.length} games ${pastFrom}-${pastTo}`);

  // ---- Vegas: sd of the spread-to-probability normal, by grid search on log loss ----
  const withLine = past.map((g) => ({ g, spread: spreadFor(db, g.game_id) })).filter((x): x is { g: GameRow; spread: number } => x.spread !== null);
  if (withLine.length < 500) throw new Error(`only ${withLine.length} past games with a line`);
  let vegasSd = 11;
  let best = Infinity;
  for (let sd = 7; sd <= 16; sd += 0.05) {
    const ll = withLine.reduce((a, x) => a + logLoss(spreadToHomeProb(x.spread, sd), won(x.g)), 0);
    if (ll < best) [best, vegasSd] = [ll, +sd.toFixed(2)];
  }
  log(`vegas: sd ${vegasSd} on ${withLine.length} games with a line`);

  // ---- Anchor: a*logit(vegas) + b*logit(elo), out-of-fold Elo; checked leave-one-season-out ----
  const anchorSample = (x: { g: GameRow; spread: number }): Sample => ({
    x: [logit(clamp(spreadToHomeProb(x.spread, vegasSd), 0.005, 0.995)), logit(clamp(eloOof.get(x.g.game_id)!, 0.005, 0.995))],
    y: won(x.g),
  });
  const anchorOof: { p: number; y: number; line: number; elo: number }[] = [];
  for (const s of seasons) {
    const train = withLine.filter((x) => x.g.season !== s);
    if (train.length < 100) continue;
    const f = fitLogistic(train.map(anchorSample));
    for (const x of withLine.filter((y) => y.g.season === s)) {
      const sm = anchorSample(x);
      anchorOof.push({ p: sigmoid(f.b[0] * sm.x[0] + f.b[1] * sm.x[1]), y: sm.y, line: spreadToHomeProb(x.spread, vegasSd), elo: eloOof.get(x.g.game_id)! });
    }
  }
  const anchor = fitLogistic(withLine.map(anchorSample));
  log(`anchor: a_vegas ${anchor.b[0].toFixed(4)} b_model ${anchor.b[1].toFixed(4)} on ${withLine.length} games`);

  // ---- Net rating: this season's games, point-in-time daily ratings; checked on the last third ----
  const nr = new NetRatings(db);
  const cur = d1Finals(db, current, current)
    .filter((g) => g.start_utc < opts.now.toISOString())
    .map((g) => ({ g, a: nr.get(current, g.home_team_id, g.start_utc), b: nr.get(current, g.away_team_id, g.start_utc) }))
    .filter((x) => x.a && x.b) as { g: GameRow; a: { net: number }; b: { net: number } }[];
  if (cur.length < 300) throw new Error(`only ${cur.length} games this season with point-in-time net ratings; run \`npm run ratings:history\``);
  const netSample = (x: (typeof cur)[number]): Sample => ({ x: [x.a.net - x.b.net, h(x.g)], y: won(x.g) });
  const cut = Math.floor(cur.length * (2 / 3));
  const netTrain = fitLogistic(cur.slice(0, cut).map(netSample));
  const net = fitLogistic(cur.map(netSample));
  log(`net: b_diff ${net.b[0].toFixed(5)} b_home ${net.b[1].toFixed(4)} on ${cur.length} games of ${current}`);

  // ---- Checks ----
  const pastCheck = {
    games_with_line: anchorOof.length,
    line: score(anchorOof.map((x) => ({ p: x.line, y: x.y }))),
    elo: score(anchorOof.map((x) => ({ p: x.elo, y: x.y }))),
    anchor: score(anchorOof.map((x) => ({ p: x.p, y: x.y }))),
    half_elo_half_line: score(anchorOof.map((x) => ({ p: (x.elo + x.line) / 2, y: x.y }))),
  };
  const test = cur.slice(cut);
  const testRows = test.map((x) => {
    const y = won(x.g);
    const pNet = sigmoid(netTrain.b[0] * (x.a.net - x.b.net) + netTrain.b[1] * h(x.g));
    const pElo = x.g.home_elo_start !== null && x.g.away_elo_start !== null ? sigmoid(elo.b[0] * (x.g.home_elo_start - x.g.away_elo_start) + elo.b[1] * h(x.g)) : pNet;
    const sp = spreadFor(db, x.g.game_id);
    const pLine = sp === null ? null : spreadToHomeProb(sp, vegasSd);
    const p1 = (pNet + pElo) / 2;
    const pA = pLine === null ? p1 : sigmoid(anchor.b[0] * logit(clamp(pLine, 0.005, 0.995)) + anchor.b[1] * logit(clamp(p1, 0.005, 0.995)));
    return { y, pNet, pElo, p1, pLine, pA };
  });
  const lined = testRows.filter((r) => r.pLine !== null);
  const currentCheck = {
    period: `${test[0].g.start_utc.slice(0, 10)}..${test[test.length - 1].g.start_utc.slice(0, 10)} (net fit on the games before)`,
    games: test.length,
    net: score(testRows.map((r) => ({ p: r.pNet, y: r.y }))),
    elo: score(testRows.map((r) => ({ p: r.pElo, y: r.y }))),
    v1_blend: score(testRows.map((r) => ({ p: r.p1, y: r.y }))),
    with_line: {
      games: lined.length,
      line: score(lined.map((r) => ({ p: r.pLine!, y: r.y }))),
      v1_blend: score(lined.map((r) => ({ p: r.p1, y: r.y }))),
      v2_anchor: score(lined.map((r) => ({ p: r.pA, y: r.y }))),
    },
  };

  return {
    model_version: 'v1-blend',
    anchor_version: 'v2-anchor',
    fitted_at: opts.now.toISOString(),
    clamp: [0.02, 0.98],
    elo: { b_diff: elo.b[0], b_home: elo.b[1], n: elo.n, seasons: `${pastFrom}-${pastTo}`, log_loss: +elo.logLoss.toFixed(4) },
    net: { b_diff: net.b[0], b_home: net.b[1], n: net.n, seasons: `${current}`, log_loss: +net.logLoss.toFixed(4) },
    vegas_sd: vegasSd,
    anchor: { a_vegas: anchor.b[0], b_model: anchor.b[1], n: anchor.n, seasons: `${pastFrom}-${pastTo}` },
    backtest: { past_leave_one_season_out: pastCheck, current_season_holdout: currentCheck },
  };
}
