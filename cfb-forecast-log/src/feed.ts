/**
 * Data feed: the project's logged forecasts as JSON for other people's code.
 *
 * Public (npm run publish -> drewsaenz.github.io/cfb/data/): games, forecasts, spreads, results.
 * Private (Forecast Desk /api/feed/*, view-only over Tailscale): the same plus facts.json, the
 * structured injury/availability facts. Never in either: raw ratings (FEI terms), transcripts or
 * article text beyond the one-line fact detail, API keys.
 *
 * Big tables are columnar ({ columns, rows }) to keep the files small. Manual rows are left out
 * (not scored, can repeat). Read-only: no writes, no network.
 */
import type { Db } from './db';
import { compareAccuracy, onePerGame, type ScoreRow } from './score';

export const FEED_VERSION = 1;

export interface Table {
  columns: string[];
  rows: unknown[][];
}

const r4 = (x: unknown) => (typeof x === 'number' && !Number.isInteger(x) ? Math.round(x * 1e4) / 1e4 : x);

function table(rows: Record<string, unknown>[], columns: string[]): Table {
  return { columns, rows: rows.map((r) => columns.map((c) => r4(r[c] ?? null))) };
}

const GAME_COLS = ['game_id', 'season', 'week', 'kickoff_utc', 'home_team', 'away_team', 'neutral_site', 'home_points', 'away_points', 'completed'];
const FORECAST_COLS = ['id', 'game_id', 'ticker', 'yes_team', 'snapshot_kind', 'snapshot_utc', 'model_version', 'my_prob', 'yes_bid', 'yes_ask', 'market_mid', 'poly_bid', 'poly_ask', 'poly_mid', 'vegas_spread', 'vegas_prob', 'outcome', 'resolved_at', 'void_reason'];
const SPREAD_COLS = ['id', 'game_id', 'snapshot_kind', 'snapshot_utc', 'model_version', 'home_margin', 'vegas_spread', 'ratings_margin', 'injury_term'];
const FACT_COLS = ['id', 'as_of', 'team', 'player', 'position', 'status', 'scope', 'game_ref', 'role', 'confidence', 'official', 'source', 'source_title', 'detail'];

export function feedGames(db: Db): Table {
  const rows = db
    .prepare(
      `SELECT ${GAME_COLS.join(', ')} FROM games
        WHERE game_id IN (SELECT game_id FROM forecasts WHERE snapshot_kind <> 'manual'
                          UNION SELECT game_id FROM spread_forecasts WHERE snapshot_kind <> 'manual')
        ORDER BY kickoff_utc, game_id`,
    )
    .all() as Record<string, unknown>[];
  return table(rows, GAME_COLS);
}

export function feedForecasts(db: Db): Table {
  const rows = db
    .prepare(
      `SELECT f.id, f.game_id, f.ticker, m.yes_team, f.snapshot_kind, f.snapshot_utc, f.model_version, f.my_prob, f.yes_bid, f.yes_ask,
              f.market_mid, f.poly_bid, f.poly_ask, f.poly_mid, f.vegas_spread, f.vegas_prob, f.outcome, f.resolved_at, v.reason AS void_reason
         FROM forecasts f LEFT JOIN markets m ON m.ticker = f.ticker LEFT JOIN forecast_voids v ON v.forecast_id = f.id
        WHERE f.snapshot_kind <> 'manual' ORDER BY f.id`,
    )
    .all() as Record<string, unknown>[];
  return table(rows, FORECAST_COLS);
}

export function feedSpreads(db: Db): Table {
  const rows = db.prepare(`SELECT ${SPREAD_COLS.join(', ')} FROM spread_forecasts WHERE snapshot_kind <> 'manual' ORDER BY id`).all() as Record<string, unknown>[];
  return table(rows, SPREAD_COLS);
}

export interface ResultLine {
  model_version: string;
  snapshot_kind: string;
  week: number | 'all';
  season: number;
  n: number;
  brier: { model: number | null; kalshi: number | null; vegas: number | null; polymarket?: number | null };
  log_loss: { model: number | null; kalshi: number | null; vegas: number | null };
}

/** Brier and log loss per model and snapshot kind, season to date and by week. One market per game, voids excluded. */
export function feedResults(db: Db): ResultLine[] {
  const raw = db
    .prepare(
      `SELECT f.game_id, f.ticker, f.snapshot_kind, f.model_version, f.my_prob, f.market_mid, f.poly_mid, f.vegas_prob, f.yes_bid, f.yes_ask, f.outcome, g.season, g.week
         FROM forecasts f JOIN games g ON g.game_id = f.game_id
        WHERE f.snapshot_kind <> 'manual' AND f.outcome IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM forecast_voids v WHERE v.forecast_id = f.id)`,
    )
    .all() as (ScoreRow & { season: number; week: number })[];
  const rows = onePerGame(raw);
  const groups = new Map<string, typeof rows>();
  const add = (k: string, r: (typeof rows)[number]) => (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  for (const r of rows) {
    add(`${r.model_version}|${r.snapshot_kind}|${r.season}|all`, r);
    add(`${r.model_version}|${r.snapshot_kind}|${r.season}|${r.week}`, r);
  }
  const out: ResultLine[] = [];
  for (const [k, g] of groups) {
    const [model_version, snapshot_kind, season, week] = k.split('|');
    const a = compareAccuracy(g);
    out.push({
      model_version,
      snapshot_kind,
      season: Number(season),
      week: week === 'all' ? 'all' : Number(week),
      n: g.length,
      brier: { model: r4(a.mine.brier) as number | null, kalshi: r4(a.market.brier) as number | null, vegas: r4(a.vegas.brier) as number | null, polymarket: r4(a.poly.brier) as number | null },
      log_loss: { model: r4(a.mine.logLoss) as number | null, kalshi: r4(a.market.logLoss) as number | null, vegas: r4(a.vegas.logLoss) as number | null },
    });
  }
  const wk = (w: number | 'all') => (w === 'all' ? -1 : w);
  return out.sort((x, y) => x.model_version.localeCompare(y.model_version) || x.snapshot_kind.localeCompare(y.snapshot_kind) || x.season - y.season || wk(x.week) - wk(y.week));
}

/** Private only: structured availability facts (no transcript text beyond each fact's one-line detail). */
export function feedFacts(db: Db, days = 60, now = new Date()): Table {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, as_of, COALESCE(team, team_raw) AS team, player, position, status, scope, game_ref, role, confidence,
              model = 'availability-report' AS official, source_channel AS source, source_title, detail
         FROM news_facts WHERE as_of >= ? ORDER BY as_of DESC, id DESC`,
    )
    .all(since) as Record<string, unknown>[];
  return table(rows, FACT_COLS);
}

const DESCRIPTIONS: Record<string, string> = {
  'games.json': 'Every game with a logged forecast. home_points/away_points/completed fill in after the game.',
  'forecasts.json': 'Win-probability forecasts. my_prob = P(yes_team wins) from model_version; Kalshi yes_bid/yes_ask in cents and market_mid at the same moment; poly_bid/poly_ask (cents) and poly_mid are the Polymarket price for the same team (from 2026-12-12; poly_mid only when the two sides are within 10 cents); vegas_spread is home-perspective (negative = home favored), vegas_prob = P(yes_team wins) from it (normal, sd 13.5). outcome 1/0 once graded; void_reason set when a row cannot be graded fairly. Kalshi lists one market per team, so each game appears twice per model and snapshot (mirror images); keep one ticker per game when scoring.',
  'spreads.json': 'Point-spread model (m1-margin): home_margin = predicted home minus away points; vegas_spread home-perspective at the snapshot.',
  'results.json': 'Brier score and log loss (lower is better) per model and snapshot kind, season to date (week "all") and by week. One market per game, voided rows excluded.',
  'facts.json': 'Injury/availability facts extracted from official reports, shows and articles: status (out, doubtful, questionable, probable, available, returning, limited), game_ref (upcoming, previous = a recap, season), official = conference availability report. Last 60 days.',
};

/** Every file of the feed. includePrivate adds facts.json (Forecast Desk only, never published). */
export function buildFeed(db: Db, opts: { includePrivate?: boolean; now?: Date } = {}): Record<string, unknown> {
  const now = opts.now ?? new Date();
  const files: Record<string, unknown> = {
    'games.json': feedGames(db),
    'forecasts.json': feedForecasts(db),
    'spreads.json': feedSpreads(db),
    'results.json': feedResults(db),
  };
  if (opts.includePrivate) files['facts.json'] = feedFacts(db, 60, now);
  const models = db.prepare(`SELECT model_version, MIN(snapshot_utc) AS first_logged, COUNT(*) AS rows FROM forecasts WHERE snapshot_kind <> 'manual' GROUP BY 1 ORDER BY 2`).all();
  files['index.json'] = {
    feed_version: FEED_VERSION,
    generated_at: now.toISOString(),
    about: 'College football win-probability forecasts logged at fixed times (Tuesday morning, after the Wednesday availability report, Friday evening, ~90 min before kickoff) next to Kalshi and the Vegas line, then graded. Hypothetical: no bets placed. Times are UTC. Tables are { columns, rows }.',
    snapshot_kinds: { tuesday: 'Tuesday 7 AM CT', report: 'after the SEC Wednesday availability report', friday: 'Friday evening', pregame: 'about 90 minutes before kickoff' },
    main_model: 'v5.3-fused (market baseline: v3-anchor; raw ratings: v1-blend)',
    models,
    files: Object.fromEntries(Object.keys(files).map((f) => [f, DESCRIPTIONS[f] ?? ''])),
    sources: 'Games, lines: CollegeFootballData.com. Prices: Kalshi public market data.',
  };
  return files;
}
