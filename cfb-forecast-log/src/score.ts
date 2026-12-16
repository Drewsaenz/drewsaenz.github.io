/**
 * Pure scoring functions over resolved, non-manual forecast rows.
 * No DB access here so everything is unit-testable.
 */
import type { ScoringConfig } from './config';

export interface ScoreRow {
  game_id: number;
  ticker: string | null;
  snapshot_kind: string;
  model_version: string;
  my_prob: number;
  market_mid: number | null;
  /** Polymarket mid for the same team (logged from 2026-12-12; absent or NULL before). */
  poly_mid?: number | null;
  vegas_prob: number | null;
  yes_bid: number | null;
  yes_ask: number | null;
  outcome: 0 | 1;
  home_team?: string;
  away_team?: string;
  kickoff_utc?: string;
  // The canonical ticker is stable for calibration. The board can select its mirror for trading.
  entry?: ScoreRow | null;
  yes_team?: string;
}

export interface Accuracy {
  n: number;
  brier: number | null;
  logLoss: number | null;
}

const EPS = 1e-6;

export function accuracy(pairs: { p: number; y: 0 | 1 }[]): Accuracy {
  if (pairs.length === 0) return { n: 0, brier: null, logLoss: null };
  let b = 0;
  let ll = 0;
  for (const { p, y } of pairs) {
    const pc = Math.min(1 - EPS, Math.max(EPS, p));
    b += (pc - y) ** 2;
    ll -= y === 1 ? Math.log(pc) : Math.log(1 - pc);
  }
  return { n: pairs.length, brier: b / pairs.length, logLoss: ll / pairs.length };
}

export interface AccuracyComparison {
  mine: Accuracy;
  market: Accuracy;
  vegas: Accuracy;
  poly: Accuracy;
  paired?: { market: Accuracy; vegas: Accuracy; poly: Accuracy };
}

/** Brier/log loss for my_prob, market_mid and vegas_prob side by side (each over the rows where it exists). */
export function compareAccuracy(rows: ScoreRow[]): AccuracyComparison {
  return {
    paired: {
      market: accuracy(rows.filter(r => r.market_mid != null).map(r => ({p:r.my_prob,y:r.outcome}))),
      vegas: accuracy(rows.filter(r => r.vegas_prob != null).map(r => ({p:r.my_prob,y:r.outcome}))),
      poly: accuracy(rows.filter(r => r.poly_mid != null).map(r => ({p:r.my_prob,y:r.outcome}))),
    },
    mine: accuracy(rows.map((r) => ({ p: r.my_prob, y: r.outcome }))),
    market: accuracy(rows.filter((r) => r.market_mid !== null).map((r) => ({ p: r.market_mid!, y: r.outcome }))),
    vegas: accuracy(rows.filter((r) => r.vegas_prob !== null).map((r) => ({ p: r.vegas_prob!, y: r.outcome }))),
    poly: accuracy(rows.filter((r) => r.poly_mid !== null && r.poly_mid !== undefined).map((r) => ({ p: r.poly_mid!, y: r.outcome }))),
  };
}

export interface CalibrationBin {
  lo: number;
  hi: number;
  n: number;
  predicted: number | null; // mean forecast in bin
  observed: number | null; // observed win frequency in bin
}

export function calibration(pairs: { p: number; y: 0 | 1 }[], bins = 10): CalibrationBin[] {
  const out: CalibrationBin[] = Array.from({ length: bins }, (_, i) => ({ lo: i / bins, hi: (i + 1) / bins, n: 0, predicted: null, observed: null }));
  const sumP = new Array<number>(bins).fill(0);
  const sumY = new Array<number>(bins).fill(0);
  for (const { p, y } of pairs) {
    const i = Math.min(bins - 1, Math.max(0, Math.floor(p * bins)));
    out[i].n += 1;
    sumP[i] += p;
    sumY[i] += y;
  }
  for (let i = 0; i < bins; i++) {
    if (out[i].n > 0) {
      out[i].predicted = sumP[i] / out[i].n;
      out[i].observed = sumY[i] / out[i].n;
    }
  }
  return out;
}

/** Kalshi taker fee for one contract at price P (dollars): ceil(rate * P * (1-P) * 100) / 100. */
export function takerFee(priceDollars: number, rate: number): number {
  return Math.max(0, Math.ceil(rate * priceDollars * (1 - priceDollars) * 100 - 1e-9)) / 100;
}

export interface PnlSummary {
  n: number; // qualifying rows
  pnl: number; // dollars
  risked: number; // dollars put at risk (price + fees)
  roi: number | null; // pnl / risked
  wins: number;
}

export interface PnlReport {
  edge_min: number;
  taker: PnlSummary;
  maker: PnlSummary;
  skipped_no_quote: number;
  maker_caveat: string;
}

/**
 * Hypothetical 1-contract P&L per row when |my_prob - market_mid| >= edge_min.
 * Side = YES if my_prob > market_mid else NO.
 *   Taker: pay the ask (YES at yes_ask, NO at 100 - yes_bid), pay the fee.
 *   Maker: assume a fill at the bid (YES at yes_bid, NO at 100 - yes_ask), no fee.
 * Maker fills are not guaranteed, so maker P&L is an upper bound.
 */
export interface RowTrade {
  side: 'yes' | 'no';
  won: boolean;
  takerPrice: number; // dollars
  takerFee: number; // dollars
  takerPnl: number; // dollars, after fee
  makerPrice: number; // dollars
  makerPnl: number; // dollars
}

/**
 * The hypothetical 1-contract trade for one row, or why there is none:
 * 'noquote' when the row has no usable bid/ask, 'below' when the edge is
 * under edge_min. Side = YES if my_prob > market_mid else NO.
 *   Taker: pay the ask (YES at yes_ask, NO at 100 - yes_bid), pay the fee.
 *   Maker: assume a fill at the bid (YES at yes_bid, NO at 100 - yes_ask), no fee.
 */
export const WIDE_SPREAD_CENTS = 5;
export function tagFor(edge: number, model: number, vegas: number | null, bid: number | null, ask: number | null, cfg: ScoringConfig) {
  if (edge + 1e-12 < cfg.edge_min) return 'none';
  if (vegas !== null && Math.abs(model - vegas) + 1e-12 >= cfg.news_gap_min) return 'news';
  if (bid == null || ask == null || !(bid > 0 && ask < 100 && bid <= ask) || ask - bid > WIDE_SPREAD_CENTS) return 'wide';
  return model > ask / 100 + takerFee(ask / 100, cfg.taker_fee_rate) ? 'edge' : 'none';
}

type Offer = Pick<ScoreRow, 'ticker'|'my_prob'|'market_mid'|'vegas_prob'|'yes_bid'|'yes_ask'>;
export function chooseOffer<T extends Offer>(rows: T[], cfg: ScoringConfig) {
  const best = rows.filter(r => r.market_mid != null).sort((a,b) =>
    (b.my_prob - b.market_mid!) - (a.my_prob - a.market_mid!) || (a.ticker ?? '').localeCompare(b.ticker ?? ''))[0];
  if (!best) return null;
  const gap = best.my_prob - best.market_mid!;
  const tag = tagFor(gap, best.my_prob, best.vegas_prob, best.yes_bid, best.yes_ask, cfg);
  const ask = best.yes_ask == null ? null : best.yes_ask / 100;
  const fee = ask == null ? null : takerFee(ask, cfg.taker_fee_rate);
  return { best, tag, gap, ask, fee, net: ask == null ? null : best.my_prob - ask - fee! };
}

/** Preserve one stable ticker for accuracy, score only the exact board selection for P&L. */
export function boardScores<T extends ScoreRow>(rows: T[], cfg: ScoringConfig): T[] {
  const key = (r: T) => [r.game_id, r.snapshot_kind, r.model_version].join('|');
  const groups = groupBy(rows, key);
  return onePerGame(rows).map(r => {
    const offer = chooseOffer(groups.get(key(r))!, cfg);
    return { ...r, entry: offer?.tag === 'edge' ? offer.best : null };
  });
}

export function rowTrade(r: ScoreRow, cfg: ScoringConfig): RowTrade | 'noquote' | 'below' {
  if (r.entry === null) return 'below';
  if (r.entry) r = r.entry;
  if (r.market_mid === null || r.yes_bid === null || r.yes_ask === null) return 'noquote';
  const edge = r.my_prob - r.market_mid;
  if (Math.abs(edge) + 1e-12 < cfg.edge_min) return 'below';
  const buyYes = edge > 0;
  const won = buyYes ? r.outcome === 1 : r.outcome === 0;
  const takerPrice = (buyYes ? r.yes_ask : 100 - r.yes_bid) / 100;
  const makerPrice = (buyYes ? r.yes_bid : 100 - r.yes_ask) / 100;
  if (takerPrice <= 0 || takerPrice >= 1 || makerPrice <= 0 || makerPrice >= 1) return 'noquote';
  const fee = takerFee(takerPrice, cfg.taker_fee_rate);
  return {
    side: buyYes ? 'yes' : 'no',
    won,
    takerPrice,
    takerFee: fee,
    takerPnl: (won ? 1 - takerPrice : -takerPrice) - fee,
    makerPrice,
    makerPnl: won ? 1 - makerPrice : -makerPrice,
  };
}

/**
 * Hypothetical 1-contract P&L per row when |my_prob - market_mid| >= edge_min.
 * Maker fills are not guaranteed, so maker P&L is an upper bound.
 */
export function hypotheticalPnl(rows: ScoreRow[], cfg: ScoringConfig): PnlReport {
  const taker: PnlSummary = { n: 0, pnl: 0, risked: 0, roi: null, wins: 0 };
  const maker: PnlSummary = { n: 0, pnl: 0, risked: 0, roi: null, wins: 0 };
  let skipped = 0;
  for (const r of rows) {
    const t = rowTrade(r, cfg);
    if (t === 'noquote') {
      skipped += 1;
      continue;
    }
    if (t === 'below') continue;
    taker.n += 1;
    taker.risked += t.takerPrice + t.takerFee;
    taker.pnl += t.takerPnl;
    maker.n += 1;
    maker.risked += t.makerPrice;
    maker.pnl += t.makerPnl;
    if (t.won) {
      taker.wins += 1;
      maker.wins += 1;
    }
  }
  taker.roi = taker.risked > 0 ? taker.pnl / taker.risked : null;
  maker.roi = maker.risked > 0 ? maker.pnl / maker.risked : null;
  return {
    edge_min: cfg.edge_min,
    taker,
    maker,
    skipped_no_quote: skipped,
    maker_caveat: 'Maker fills are assumed at the bid and are NOT guaranteed; treat maker P&L as an upper bound.',
  };
}

export interface EdgeDecay {
  games: number;
  tuesday: AccuracyComparison;
  pregame: AccuracyComparison;
}

/** Brier for tuesday vs pregame rows restricted to (game, ticker, model) pairs that have both. */
export function edgeDecay(rows: ScoreRow[]): EdgeDecay {
  const key = (r: ScoreRow) => `${r.game_id}|${r.ticker}|${r.model_version}`;
  const tues = new Map(rows.filter((r) => r.snapshot_kind === 'tuesday').map((r) => [key(r), r]));
  const pre = new Map(rows.filter((r) => r.snapshot_kind === 'pregame').map((r) => [key(r), r]));
  const both = [...tues.keys()].filter((k) => pre.has(k));
  return {
    games: both.length,
    tuesday: compareAccuracy(both.map((k) => tues.get(k)!)),
    pregame: compareAccuracy(both.map((k) => pre.get(k)!)),
  };
}

export interface NewsCheck {
  flagged: ScoreRow[];
  clean: ScoreRow[];
  reasons: Map<ScoreRow, string>;
  flaggedAcc: AccuracyComparison;
  cleanAcc: AccuracyComparison;
  allPnl: PnlReport;
  cleanPnl: PnlReport;
}

/**
 * Split rows into "news-flagged" and "clean". A row is flagged when a
 * pre-kickoff quarterback flag exists for its game, or when the model and the
 * closing line disagree by at least `news_gap_min` (the market pricing in
 * something the ratings cannot see). Scoring the clean rows alone shows how
 * much of the apparent edge survives once news-explained gaps are removed.
 */
export function newsCheck(rows: ScoreRow[], qbFlags: Map<number, string[]>, cfg: ScoringConfig): NewsCheck {
  const flagged: ScoreRow[] = [];
  const clean: ScoreRow[] = [];
  const reasons = new Map<ScoreRow, string>();
  for (const r of rows) {
    const qb = qbFlags.get(r.game_id);
    const gap = r.vegas_prob === null ? null : Math.abs(r.my_prob - r.vegas_prob);
    if (qb && qb.length) {
      reasons.set(r, qb.join('; '));
      flagged.push(r);
    } else if (gap !== null && gap >= cfg.news_gap_min) {
      reasons.set(r, `model vs Vegas gap ${gap.toFixed(2)}`);
      flagged.push(r);
    } else {
      clean.push(r);
    }
  }
  return {
    flagged,
    clean,
    reasons,
    flaggedAcc: compareAccuracy(flagged),
    cleanAcc: compareAccuracy(clean),
    allPnl: hypotheticalPnl(rows, cfg),
    cleanPnl: hypotheticalPnl(clean, cfg),
  };
}

/**
 * One row per (game, snapshot kind, model). Kalshi lists a market for each
 * team, and the two are mirror images: the same forecast, the same bet. Scoring
 * both counts every game twice and doubles hypothetical P&L. Keeps the market
 * with the alphabetically first ticker, so the choice never depends on the result.
 */
export function onePerGame<T extends ScoreRow>(rows: T[]): T[] {
  const best = new Map<string, T>();
  for (const r of rows) {
    const k = `${r.game_id}|${r.snapshot_kind}|${r.model_version}`;
    const cur = best.get(k);
    if (!cur || (r.ticker ?? '') < (cur.ticker ?? '')) best.set(k, r);
  }
  return rows.filter((r) => best.get(`${r.game_id}|${r.snapshot_kind}|${r.model_version}`) === r);
}

export function groupBy<T>(rows: T[], keyFn: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = keyFn(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(r);
  }
  return m;
}
