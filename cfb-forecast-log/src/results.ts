/**
 * Season results for the tracker page: stat tiles plus three charts (Brier by
 * week, cumulative hypothetical P&L, calibration), all from resolved Tuesday
 * rows. Charts are inline SVG so the page stays one self-contained file.
 * Colors follow the dataviz reference palette (slots 1-3), validated against
 * the tracker's card surfaces; every chart has a legend or title naming its
 * series and a table view.
 */
import { DEFAULT_FOCUS_MODELS, type ScoringConfig } from './config';
import type { Db } from './db';
import { boardScores, calibration, compareAccuracy, groupBy, hypotheticalPnl, onePerGame, rowTrade, type AccuracyComparison, type CalibrationBin, type PnlReport, type ScoreRow } from './score';

export interface ResultRow extends ScoreRow {
  season: number;
  week: number;
  kickoff_utc: string;
  yes_team: string;
}

export interface WeekPoint {
  label: string;
  acc: AccuracyComparison;
}

export interface TradePoint {
  n: number;
  label: string;
  taker: number; // cumulative dollars
  maker: number;
}

/** One graded week across models: Kalshi and Vegas from every graded game, plus each focus model's Brier where it has rows. */
export interface HistoryWeek {
  label: string;
  n: number;
  kalshi: number | null;
  vegas: number | null;
  models: Record<string, number | null>;
}

/** One forecaster against Kalshi on the same games. gap > 0: ahead of Kalshi (lower Brier). lo/hi: 95% range of that gap. */
export interface VersusRow {
  name: string;
  kind: 'main' | 'read' | 'other' | 'vegas';
  n: number;
  from: string;
  brier: number;
  kalshi: number;
  gap: number;
  lo: number;
  hi: number;
}

export interface ResultsView {
  /** Every model (and the Vegas line) against Kalshi on the games it logged; absent in older callers and tests. */
  versus?: VersusRow[];
  /** The by-week chart over every graded week (all focus models); absent in older callers and tests. */
  history?: { models: string[]; weeks: HistoryWeek[]; focus?: string[] };
  modelVersion: string;
  rows: number;
  overall: AccuracyComparison;
  pnl: PnlReport;
  weeks: WeekPoint[];
  trades: TradePoint[];
  calibration: CalibrationBin[];
}

export function collectResults(db: Db, cfg: ScoringConfig): ResultsView | null {
  // The first focus model with at least two graded weeks of Tuesday rows. A model added mid-season
  // has one week or none, which makes the by-week chart a single dot, so until it has two the page
  // shows the focus model with the most graded weeks (then the most-graded model of any kind).
  const graded = db
    .prepare(
      `SELECT f.model_version, COUNT(*) AS n, COUNT(DISTINCT g.season || '-' || g.week) AS weeks
         FROM forecasts f JOIN games g ON g.game_id = f.game_id
        WHERE f.snapshot_kind = 'tuesday' AND f.outcome IS NOT NULL GROUP BY 1 ORDER BY weeks DESC, n DESC`,
    )
    .all() as { model_version: string; n: number; weeks: number }[];
  const focus = cfg.focus_models ?? DEFAULT_FOCUS_MODELS;
  const inFocus = focus.map((m) => graded.find((g) => g.model_version === m)).filter((g) => g !== undefined);
  const top = inFocus.find((g) => g.weeks >= 2) ?? [...inFocus].sort((a, b) => b.weeks - a.weeks)[0] ?? graded[0];
  if (!top) return null;
  const rows = db
    .prepare(
      `SELECT f.game_id, f.ticker, f.snapshot_kind, f.model_version, f.my_prob, f.market_mid, f.vegas_prob, f.yes_bid, f.yes_ask, f.outcome,
              g.season, g.week, g.kickoff_utc, m.yes_team
         FROM forecasts f JOIN games g ON g.game_id = f.game_id JOIN markets m ON m.ticker = f.ticker
        WHERE f.snapshot_kind = 'tuesday' AND f.outcome IS NOT NULL AND f.model_version = ?
        ORDER BY g.kickoff_utc, f.ticker`,
    )
    .all(top.model_version) as ResultRow[];
  const view = buildResults(top.model_version, boardScores(rows, cfg), cfg);
  const all = db
    .prepare(
      `SELECT f.game_id, f.ticker, f.snapshot_kind, f.model_version, f.my_prob, f.market_mid, f.vegas_prob, f.yes_bid, f.yes_ask, f.outcome,
              g.season, g.week, g.kickoff_utc, m.yes_team
         FROM forecasts f JOIN games g ON g.game_id = f.game_id JOIN markets m ON m.ticker = f.ticker
        WHERE f.snapshot_kind = 'tuesday' AND f.outcome IS NOT NULL
        ORDER BY g.kickoff_utc, f.ticker`,
    )
    .all() as ResultRow[];
  // Every model with graded Tuesday rows, focus models first (in focus order), then the rest by the week they joined.
  const firstWeek = new Map<string, string>();
  for (const r of all) {
    const k = `${r.season}-${String(r.week).padStart(2, '0')}`;
    if (!firstWeek.has(r.model_version) || k < firstWeek.get(r.model_version)!) firstWeek.set(r.model_version, k);
  }
  const models = [...firstWeek.keys()].sort((a, b) => {
    const fa = focus.indexOf(a);
    const fb = focus.indexOf(b);
    if (fa >= 0 || fb >= 0) return (fa < 0 ? 99 : fa) - (fb < 0 ? 99 : fb);
    return firstWeek.get(a)!.localeCompare(firstWeek.get(b)!) || a.localeCompare(b);
  });
  const one = onePerGame(all);
  return { ...view, versus: buildVersus(one, models, top.model_version, focus), history: { ...buildHistory(one, models), focus: models.filter((m) => focus.includes(m)) } };
}

/** Mean paired difference in squared error, b minus a (positive: a is the better forecaster), with a 95% range. */
function paired(ps: { a: number; b: number; y: number }[]) {
  const n = ps.length;
  const d = ps.map((x) => (x.b - x.y) ** 2 - (x.a - x.y) ** 2);
  const gap = d.reduce((t, x) => t + x, 0) / n;
  const se = n > 1 ? Math.sqrt(d.reduce((t, x) => t + (x - gap) ** 2, 0) / (n - 1) / n) : 0;
  return {
    n,
    gap,
    lo: gap - 1.96 * se,
    hi: gap + 1.96 * se,
    brier: ps.reduce((t, x) => t + (x.a - x.y) ** 2, 0) / n,
    kalshi: ps.reduce((t, x) => t + (x.b - x.y) ** 2, 0) / n,
  };
}

/**
 * Each model against Kalshi on the games that model logged (one market per game, rows with a Kalshi price),
 * so a model added mid-season is not compared with a season it never saw. The Vegas line gets the same
 * treatment over every graded game. Order: main model, the other read models, Vegas, the rest.
 */
export function buildVersus(rows: ResultRow[], models: string[], main: string, focus: string[]): VersusRow[] {
  const priced = rows.filter((r) => r.market_mid !== null);
  const out: VersusRow[] = [];
  for (const m of models) {
    const mr = priced.filter((r) => r.model_version === m);
    if (mr.length === 0) continue;
    out.push({ name: m, kind: m === main ? 'main' : focus.includes(m) ? 'read' : 'other', from: `Wk ${mr[0].week}`, ...paired(mr.map((r) => ({ a: r.my_prob, b: r.market_mid!, y: r.outcome! }))) });
  }
  const games = new Map<number, ResultRow>();
  for (const r of priced) if (r.vegas_prob !== null && !games.has(r.game_id)) games.set(r.game_id, r);
  const g = [...games.values()];
  if (g.length > 0) out.push({ name: 'Vegas line', kind: 'vegas', from: `Wk ${g[0].week}`, ...paired(g.map((r) => ({ a: r.vegas_prob!, b: r.market_mid!, y: r.outcome! }))) });
  const rank = { main: 0, read: 1, vegas: 2, other: 3 };
  return out.map((v, i) => ({ v, i })).sort((a, b) => rank[a.v.kind] - rank[b.v.kind] || a.i - b.i).map((x) => x.v);
}

/**
 * Brier by week for several models on one axis. The market lines use every graded game that week
 * (one market per game, whichever model's row carries it), so a model added mid-season still sits
 * next to the full Kalshi and Vegas history.
 */
export function buildHistory(rows: ResultRow[], models: string[]): { models: string[]; weeks: HistoryWeek[] } {
  const brier = (ps: { p: number; y: number }[]) => (ps.length === 0 ? null : ps.reduce((s, x) => s + (x.p - x.y) ** 2, 0) / ps.length);
  const weeks = [...groupBy(rows, (r) => `${r.season}-${String(r.week).padStart(2, '0')}`).entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, wr]) => {
      const games = new Map<number, ResultRow>();
      for (const r of wr) if (!games.has(r.game_id)) games.set(r.game_id, r);
      const g = [...games.values()];
      const out: Record<string, number | null> = {};
      for (const m of models) out[m] = brier(wr.filter((r) => r.model_version === m).map((r) => ({ p: r.my_prob, y: r.outcome! })));
      return {
        label: `Wk ${wr[0].week}`,
        n: g.length,
        kalshi: brier(g.filter((r) => r.market_mid !== null).map((r) => ({ p: r.market_mid!, y: r.outcome! }))),
        vegas: brier(g.filter((r) => r.vegas_prob !== null).map((r) => ({ p: r.vegas_prob!, y: r.outcome! }))),
        models: out,
      };
    });
  return { models, weeks };
}

export function buildResults(modelVersion: string, rows: ResultRow[], cfg: ScoringConfig): ResultsView {
  const weeks = [...groupBy(rows, (r) => `${r.season}-${String(r.week).padStart(2, '0')}`).entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, wr]) => ({ label: `Wk ${wr[0].week}`, acc: compareAccuracy(wr) }));
  const trades: TradePoint[] = [];
  let taker = 0;
  let maker = 0;
  for (const r of rows) {
    const t = rowTrade(r, cfg);
    if (typeof t === 'string') continue;
    taker += t.takerPnl;
    maker += t.makerPnl;
    const team = t.side === 'yes' ? (r.entry?.yes_team ?? r.yes_team) : `not ${r.yes_team}`;
    trades.push({ n: trades.length + 1, label: `Wk ${r.week} · ${team} · ${t.won ? 'won' : 'lost'}`, taker, maker });
  }
  return {
    modelVersion,
    rows: rows.length,
    overall: compareAccuracy(rows),
    pnl: hypotheticalPnl(rows, cfg),
    weeks,
    trades,
    calibration: calibration(rows.map((r) => ({ p: r.my_prob, y: r.outcome })), cfg.calibration_bins),
  };
}

// ---------------------------------------------------------------- rendering

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const money = (x: number) => `${x < 0 ? '−' : '+'}$${Math.abs(x).toFixed(2)}`;
const f3 = (x: number | null) => (x === null ? 'n/a' : x.toFixed(3));
const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);

interface Series {
  name: string;
  color: string; // CSS var
  /** Line weight: 'strong' for the markets, 'faint' for older models; default in between. */
  weight?: 'strong' | 'normal' | 'faint';
  /** Stable id for toggling the series from its legend (point-hover charts). */
  key?: string;
  values: (number | null)[];
  tips: string[];
}

/** Nice round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, target = 4): number[] {
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.1 || 1;
    lo -= pad;
    hi += pad;
  }
  const raw = (hi - lo) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  if (out[out.length - 1] < hi) out.push(Number((out[out.length - 1] + step).toFixed(10)));
  return out;
}

const W = 640;
const H = 230;
const M = { l: 52, r: 16, t: 12, b: 30 };

/** Fewer graded games than this and a week is left off the by-week chart (display only; scoring is unchanged). */
export const THIN_WEEK_GAMES = 10;

function lineChart(opts: { series: Series[]; xLabels: string[]; xTickEvery?: number; yFmt: (v: number) => string; zero?: boolean; dots: 'all' | 'end'; label: string; pointHover?: boolean }): string {
  const all = opts.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (opts.zero) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  const ticks = niceTicks(lo, hi);
  const y0 = ticks[0];
  const y1 = ticks[ticks.length - 1];
  const n = opts.xLabels.length;
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;
  const x = (i: number) => (n === 1 ? M.l + pw / 2 : M.l + (pw * i) / (n - 1));
  const y = (v: number) => M.t + ph - ((v - y0) / (y1 - y0)) * ph;

  const grid = ticks
    .map((t) => `<line x1="${M.l}" x2="${W - M.r}" y1="${y(t)}" y2="${y(t)}" class="${opts.zero && t === 0 ? 'base' : 'grid'}"/><text x="${M.l - 8}" y="${y(t) + 4}" class="tick" text-anchor="end">${esc(opts.yFmt(t))}</text>`)
    .join('');
  const every = opts.xTickEvery ?? 1;
  const xt = opts.xLabels
    .map((l, i) => (i % every === 0 || i === n - 1 ? `<text x="${x(i)}" y="${H - 8}" class="tick" text-anchor="middle">${esc(l)}</text>` : ''))
    .join('');
  const marks = opts.series
    .map((s, si) => {
      const pts = s.values.map((v, i) => (v === null ? null : [x(i), y(v)] as const));
      const segs: string[] = [];
      let cur: string[] = [];
      for (const p of pts) {
        if (p) cur.push(`${p[0].toFixed(1)},${p[1].toFixed(1)}`);
        else if (cur.length) (segs.push(cur.join(' ')), (cur = []));
      }
      if (cur.length) segs.push(cur.join(' '));
      const lines = segs.filter((sg) => sg.includes(' ')).map((sg) => `<polyline points="${sg}" fill="none" stroke="var(${s.color})" stroke-width="${s.weight === 'strong' ? 4 : s.weight === 'faint' ? 1.25 : 2}"${s.weight === 'faint' ? ' stroke-opacity="0.4"' : ''} stroke-linejoin="round" stroke-linecap="round"/>`).join('');
      const lastIdx = pts.map((p, i) => (p ? i : -1)).filter((i) => i >= 0).pop();
      const dots = pts
        .map((p, i) =>
          p && (opts.dots === 'all' || i === lastIdx)
            ? `<circle cx="${p[0]}" cy="${p[1]}" r="${s.weight === 'strong' ? 5 : s.weight === 'faint' ? 2.5 : 3.5}" fill="var(${s.color})"${s.weight === 'faint' ? ' fill-opacity="0.5"' : ''} class="ring${opts.pointHover ? ' pt' : ''}"${opts.pointHover ? ` data-ptip="${esc(`${opts.xLabels[i]}\n${s.tips[i]}`)}"` : ''}/>`
            : '',
        )
        .join('');
      return opts.pointHover ? `<g class="ser"${s.key ? ` data-k="${esc(s.key)}"` : ''}>${lines + dots}</g>` : lines + dots;
    })
    .join('');
  // Hit targets: one invisible column per x position carrying every series' value.
  const colW = n === 1 ? pw : pw / (n - 1);
  const hits = opts.pointHover ? '' : opts.xLabels
    .map((l, i) => {
      const tip = [l, ...opts.series.map((s) => s.tips[i]).filter(Boolean)].join('\n');
      return `<rect x="${x(i) - colW / 2}" y="${M.t}" width="${colW}" height="${ph}" class="hit" data-tip="${esc(tip)}" data-x="${x(i)}"/>`;
    })
    .join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label)}" class="chart${opts.pointHover ? ' ph' : ''}">${grid}${xt}<line class="xhair" x1="0" x2="0" y1="${M.t}" y2="${M.t + ph}"/>${marks}${hits}</svg>`;
}

function calibrationChart(bins: CalibrationBin[]): string {
  const S = 260;
  const m = { l: 44, r: 12, t: 10, b: 34 };
  const pw = S - m.l - m.r;
  const ph = S - m.t - m.b;
  const x = (v: number) => m.l + v * pw;
  const y = (v: number) => m.t + ph - v * ph;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const grid = ticks
    .map(
      (t) =>
        `<line x1="${x(0)}" x2="${x(1)}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${m.l - 6}" y="${y(t) + 4}" class="tick" text-anchor="end">${t * 100}%</text>` +
        `<text x="${x(t)}" y="${S - 18}" class="tick" text-anchor="middle">${t * 100}%</text>`,
    )
    .join('');
  const diag = `<line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" class="ref"/>`;
  const maxN = Math.max(1, ...bins.map((b) => b.n));
  const dots = bins
    .filter((b) => b.n > 0)
    .map((b) => {
      const rad = (3 + 5 * Math.sqrt(b.n / maxN)).toFixed(1);
      const tip = `Model said ${(b.lo * 100).toFixed(0)}–${(b.hi * 100).toFixed(0)}%\nAverage forecast ${pct(b.predicted)}\nActually won ${pct(b.observed)}\n${b.n} picks`;
      return `<circle cx="${x(b.predicted!)}" cy="${y(b.observed!)}" r="${rad}" fill="var(--s1)" class="ring"/><circle cx="${x(b.predicted!)}" cy="${y(b.observed!)}" r="12" class="hitc" data-tip="${esc(tip)}"/>`;
    })
    .join('');
  return `<svg viewBox="0 0 ${S} ${S}" role="img" aria-label="Calibration: forecast vs actual win rate" class="chart calib">${grid}${diag}${dots}<text x="${x(0.5)}" y="${S - 2}" class="tick" text-anchor="middle">Model's forecast</text><text transform="translate(10 ${y(0.5)}) rotate(-90)" class="tick" text-anchor="middle">Actually won</text></svg>`;
}

const legend = (items: { name: string; color: string; weight?: Series['weight'] }[]) =>
  `<div class="legend">${items.map((i) => `<span${i.weight ? ` class="${i.weight}"` : ''}><i style="background:var(${i.color})"></i>${esc(i.name)}</span>`).join('')}</div>`;

const table = (head: string[], body: string[][]) =>
  `<details><summary>Show table</summary><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></details>`;

const short = (m: string) => m.replace(/-(fused|anchor|blend|avail|qb)$/, '');
const signed = (x: number, d = 3) => `${x < 0 ? '−' : '+'}${Math.abs(x).toFixed(d)}`;
const ahead = (x: number | null) => (x === null ? '' : Math.abs(x) < 0.0005 ? 'level with the model' : x > 0 ? `model ahead by ${x.toFixed(3)}` : `model behind by ${(-x).toFixed(3)}`);

function versusRows(rows: VersusRow[], ext: number): string {
  const pos = (x: number) => Math.min(100, Math.max(0, 50 + (x / ext) * 50));
  return rows
    .map((v) => {
      const call = v.lo > 0 ? 'ahead' : v.hi < 0 ? 'behind' : 'too close to call';
      const who = v.kind === 'vegas' ? 'Vegas' : short(v.name);
      const tip = `${who} on ${v.n} games\n${who} Brier ${v.brier.toFixed(4)}\nKalshi Brier ${v.kalshi.toFixed(4)}\n${v.gap >= 0 ? 'Ahead' : 'Behind'} by ${Math.abs(v.gap).toFixed(4)}\nCould really be ${signed(v.lo)} to ${signed(v.hi)}`;
      const l = pos(v.lo);
      return `<div class="vr ${v.kind}" data-tip="${esc(tip)}"><div class="vn">${esc(who)}${v.kind === 'main' ? ' <span class="vtag">main model</span>' : v.kind === 'vegas' ? ' <span class="vtag">the line</span>' : ''}</div><div class="vt"><i class="z"></i><i class="rg" style="left:${l.toFixed(1)}%;width:${(pos(v.hi) - l).toFixed(1)}%"></i><i class="d" style="left:${pos(v.gap).toFixed(1)}%"></i></div><div class="vv ${v.gap > 0.0005 ? 'pos' : v.gap < -0.0005 ? 'neg' : ''}">${signed(v.gap)}</div><div class="vg">${v.n} games${v.from !== rows[0].from || v.kind === 'other' ? `, from ${esc(v.from)}` : ''} · ${call}</div></div>`;
    })
    .join('');
}

function versusCard(vs: VersusRow[]): string {
  if (vs.length === 0) return '';
  const raw = Math.max(0.001, ...vs.flatMap((v) => [Math.abs(v.lo), Math.abs(v.hi)]));
  const ext = [0.005, 0.01, 0.02, 0.03, 0.05, 0.1, 0.25].find((e) => e >= raw) ?? raw;
  const top = vs.filter((v) => v.kind !== 'other');
  const rest = vs.filter((v) => v.kind === 'other');
  const ax = `<div class="vr vax"><div></div><div class="vaxl"><span>Kalshi ahead by ${ext}</span><span>even</span><span>ahead of Kalshi by ${ext}</span></div><div></div><div></div></div>`;
  return `<section class="card">
  <div class="label">Each forecaster against Kalshi</div>
  <div class="small">Brier gap on the same games, so a model added mid-season is only judged on the games it saw. Right of the middle mark is better than Kalshi. The bar is the range the gap could really be: when it crosses the middle, the difference could be luck.</div>
  <div class="vs">${ax}${versusRows(top, ext)}</div>
  ${rest.length ? `<details class="vmore"><summary>Show ${rest.length} older model${rest.length === 1 ? '' : 's'}</summary><div class="vs">${versusRows(rest, ext)}</div></details>` : ''}
</section>`;
}

export function renderResults(r: ResultsView): string {
  const o = r.overall;
  const best = [
    ['Model', o.mine.brier],
    ['Kalshi', o.market.brier],
    ['Vegas', o.vegas.brier],
  ].filter((b): b is [string, number] => b[1] !== null).sort((a, b) => a[1] - b[1])[0]?.[0];
  const tile = (label: string, value: string, sub: string, lead = false, gap: number | null = null) =>
    `<div class="tile${lead ? ' lead' : ''}"><div class="tl">${esc(label)}</div><div class="tv">${esc(value)}</div><div class="ts">${esc(sub)}</div>${gap === null ? '' : `<div class="ts ${gap > 0.0005 ? 'pos' : gap < -0.0005 ? 'neg' : ''}">${esc(ahead(gap))}</div>`}</div>`;
  const gapTo = (b: number | null, matched = o.mine.brier) => b === null || matched === null ? null : b - matched;
  const tiles = `<div class="tiles">
    ${tile('Model Brier', f3(o.mine.brier), best === 'Model' ? 'Most accurate so far' : `Behind ${best}`, best === 'Model')}
    ${tile('Kalshi Brier', f3(o.market.brier), `${o.market.n} picks`, false, gapTo(o.market.brier, o.paired?.market.brier))}
    ${tile('Vegas Brier', f3(o.vegas.brier), `${o.vegas.n} picks`, false, gapTo(o.vegas.brier, o.paired?.vegas.brier))}
    ${tile('Hypothetical P&L', money(r.pnl.taker.pnl), `${r.pnl.taker.n} taker trades · ROI ${pct(r.pnl.taker.roi)}`)}
  </div>`;

  const S3 = [
    { name: 'Model', color: '--s1' },
    { name: 'Kalshi', color: '--s2' },
    { name: 'Vegas', color: '--s3' },
  ];
  const MODEL_COLORS = ['--s1', '--s4', '--s5', '--s6', '--s7', '--s8', '--s9', '--s10'];
  const h = r.history && r.history.weeks.length > 0 ? r.history : null;
  // A week with a handful of games (Army-Navy alone, the playoff's last rounds) is one coin flip, not a trend: it stays in
  // the season numbers and the table, and off the chart, where it would set the scale for every other week.
  const full = h ? h.weeks.filter((w) => w.n >= THIN_WEEK_GAMES) : [];
  const cw = h ? (full.length > 0 ? full : h.weeks) : [];
  const thin = h ? h.weeks.filter((w) => !cw.includes(w)) : [];
  // Kalshi and Vegas are the benchmarks, so they are the boldest; v5 and later are the current models; older ones fade back.
  const isCurrent = (m: string) => /^v(\d+(\.\d+)?)/.test(m) && Number(m.match(/^v(\d+)/)![1]) >= 5;
  const modelSeries: Series[] = h
    ? h.models
        .map((m, i) => ({
          key: short(m),
          name: `${short(m)}${(() => { const k = h.weeks.findIndex((w) => w.models[m] != null); return k > 0 ? ` (from ${h.weeks[k].label})` : ''; })()}`,
          weight: (isCurrent(m) ? 'normal' : 'faint') as Series['weight'],
          color: MODEL_COLORS[i % MODEL_COLORS.length],
          values: cw.map((w) => w.models[m] ?? null),
          tips: cw.map((w) => (w.models[m] == null ? '' : `${short(m)} ${f3(w.models[m]!)}`)),
        }))
        .sort((a, b) => (a.weight === b.weight ? 0 : a.weight === 'normal' ? -1 : 1))
    : [];
  const marketSeries: Series[] = h
    ? [
        { ...S3[1], key: 'Kalshi', weight: 'strong', values: cw.map((w) => w.kalshi), tips: cw.map((w) => `Kalshi ${f3(w.kalshi)}`) },
        { ...S3[2], key: 'Vegas', weight: 'strong', values: cw.map((w) => w.vegas), tips: cw.map((w) => `Vegas ${f3(w.vegas)}`) },
      ]
    : [];
  // Legend reads markets, current models, older models. Drawn bottom to top: older models, the thick market
  // lines, then v5+ on top so a current model running right along the market stays visible.
  const legendSeries: Series[] = h
    ? [...marketSeries, ...modelSeries]
    : [
        { ...S3[0], values: r.weeks.map((w) => w.acc.mine.brier), tips: r.weeks.map((w) => `Model ${f3(w.acc.mine.brier)}`) },
        { ...S3[1], values: r.weeks.map((w) => w.acc.market.brier), tips: r.weeks.map((w) => `Kalshi ${f3(w.acc.market.brier)}`) },
        { ...S3[2], values: r.weeks.map((w) => w.acc.vegas.brier), tips: r.weeks.map((w) => `Vegas ${f3(w.acc.vegas.brier)}`) },
      ];
  const weekSeries = h ? [...modelSeries.filter((x) => x.weight === 'faint'), ...marketSeries, ...modelSeries.filter((x) => x.weight !== 'faint')] : legendSeries;
  const xLabels = h ? cw.map((w) => w.label) : r.weeks.map((w) => w.label);
  // Lines that sit within a few thousandths of each other need a fourth decimal on the axis.
  const briers = weekSeries.flatMap((x) => x.values).filter((x): x is number => x !== null);
  const brierDigits = briers.length > 0 && Math.max(...briers) - Math.min(...briers) < 0.004 ? 4 : 3;
  const weekChart = lineChart({ label: 'Brier score by week, lower is better', xLabels, yFmt: (v) => v.toFixed(brierDigits), dots: 'all', series: weekSeries, pointHover: true });
  const readKeys = h ? (h.focus ?? []).map(short) : [];
  const weekLegend = h
    ? `<div class="legend toggles" role="group" aria-label="Show or hide lines">${legendSeries
        .map((x) => `<button type="button" class="lg ${x.weight ?? ''}" data-k="${esc(x.key!)}"${readKeys.includes(x.key!) ? ' data-read="1"' : ''}${x.weight === 'normal' ? ' data-cur="1"' : ''} aria-pressed="true" title="Show or hide ${esc(x.key!)}"><i style="background:var(${x.color})"></i>${esc(x.name)}</button>`)
        .join('')}<span class="lgq" role="group" aria-label="Which lines to show">${readKeys.length ? `<button type="button" class="lgset" data-set="read">Markets + ${esc(readKeys.join(', '))}</button>` : ''}<button type="button" class="lgset" data-set="current">Markets + v5 and later</button><button type="button" class="lgset" data-set="all">All</button></span></div>`
    : legend(legendSeries.map((x) => ({ name: x.name, color: x.color, weight: x.weight })));
  // "The model" for a week: the main model, or for weeks before it existed the newest earlier version that logged.
  const ver = (m: string) => parseFloat(m.slice(1)) || 0;
  const chain = h ? [r.modelVersion, ...h.models.filter((m) => m !== r.modelVersion && ver(m) < ver(r.modelVersion)).sort((a, b) => ver(b) - ver(a))] : [];
  const weekRows = h
    ? `<div class="wkwrap"><table class="wk"><thead><tr><th>Week</th><th class="num">Games</th><th class="num">Model</th><th class="num">Kalshi</th><th class="num">Vegas</th><th class="num" title="Kalshi Brier minus the model's. Green: the model was closer that week.">Model ahead by</th></tr></thead><tbody>${h.weeks
        .map((w) => {
          const m = chain.find((c) => w.models[c] != null);
          const mb = m ? w.models[m]! : null;
          const g = mb !== null && w.kalshi !== null ? w.kalshi - mb : null;
          const few = thin.includes(w);
          if (few) return `<tr class="thin"><td>${esc(w.label)} <span class="vtag">not charted</span></td><td class="num">${w.n}</td><td class="num">${f3(mb)}${m && m !== r.modelVersion ? ` <span class="vtag">${esc(short(m))}</span>` : ''}</td><td class="num">${f3(w.kalshi)}</td><td class="num">${f3(w.vegas)}</td><td class="num"></td></tr>`;
          return `<tr><td>${esc(w.label)}</td><td class="num">${w.n}</td><td class="num">${f3(mb)}${m && m !== r.modelVersion ? ` <span class="vtag">${esc(short(m))}</span>` : ''}</td><td class="num">${f3(w.kalshi)}</td><td class="num">${f3(w.vegas)}</td><td class="num ${g === null ? '' : g > 0.0005 ? 'pos' : g < -0.0005 ? 'neg' : ''}">${g === null ? '' : signed(g)}</td></tr>`;
        })
        .join('')}</tbody></table></div>`
    : '';
  const weekTable = h
    ? table(
        ['Week', 'Games', ...h.models.map(short), 'Kalshi', 'Vegas'],
        h.weeks.map((w) => [w.label, String(w.n), ...h.models.map((m) => f3(w.models[m] ?? null)), f3(w.kalshi), f3(w.vegas)]),
      )
    : table(
        ['Week', 'Picks', 'Model', 'Kalshi', 'Vegas'],
        r.weeks.map((w) => [w.label, String(w.acc.mine.n), f3(w.acc.mine.brier), f3(w.acc.market.brier), f3(w.acc.vegas.brier)]),
      );

  const P2 = [
    { name: 'Taker (pay the ask + fee)', color: '--s1' },
    { name: 'Maker (fill at the bid, not guaranteed)', color: '--s2' },
  ];
  const pnlChart = r.trades.length
    ? lineChart({
        label: 'Cumulative hypothetical profit, one contract per trade',
        xLabels: r.trades.map((t) => `#${t.n}`),
        xTickEvery: Math.max(1, Math.ceil(r.trades.length / 6)),
        yFmt: (v) => `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(v !== 0 && Math.abs(v) < 1 ? 2 : 0)}`,
        zero: true,
        dots: 'end',
        series: [
          { ...P2[0], values: r.trades.map((t) => t.taker), tips: r.trades.map((t) => `${t.label}\nTaker total ${money(t.taker)}`) },
          { ...P2[1], values: r.trades.map((t) => t.maker), tips: r.trades.map((t) => `Maker total ${money(t.maker)}`) },
        ],
      })
    : '<p class="small">No trades cleared the edge filter yet.</p>';
  const pnlTable = table(
    ['Trade', 'Pick', 'Taker total', 'Maker total'],
    r.trades.map((t) => [`#${t.n}`, t.label, money(t.taker), money(t.maker)]),
  );

  const calTable = `<div class="wkwrap"><table class="cal"><thead><tr><th>Model said</th><th class="num">Picks</th><th class="num">Average</th><th class="num">Won</th><th class="num">Off by (pts)</th></tr></thead><tbody>${r.calibration
    .filter((b) => b.n > 0)
    .map((b) => {
      const off = (b.observed! - b.predicted!) * 100;
      return `<tr><td>${(b.lo * 100).toFixed(0)}–${(b.hi * 100).toFixed(0)}%</td><td class="num">${b.n}</td><td class="num">${pct(b.predicted)}</td><td class="num">${pct(b.observed)}</td><td class="num">${off < 0 ? '−' : '+'}${Math.abs(off).toFixed(0)}</td></tr>`;
    })
    .join('')}</tbody></table></div>`;

  return `
<h2 class="sec">Results so far <span class="small">${esc(r.modelVersion)} · ${r.rows} graded Tuesday picks</span></h2>
${tiles}
${versusCard(r.versus ?? [])}
<section class="card">
  <div class="label">Accuracy by week</div>
  <div class="small">Brier score, lower is better. A model is ahead when its line sits below Kalshi and Vegas. Each model's line starts the week it was added${h ? '; Kalshi and Vegas (thickest) cover every graded game. Click a name to hide or show its line' : ''}.${thin.length ? ` ${esc(thin.map((w) => `${w.label} (${w.n} ${w.n === 1 ? 'game' : 'games'})`).join(', '))} ${thin.length === 1 ? 'is' : 'are'} left off the chart: too few games to read. ${thin.length === 1 ? 'It still counts' : 'They still count'} in the season scores.` : ''}</div>
  ${weekLegend}
  ${weekChart}
  ${weekRows}
  ${weekTable}
</section>
<section class="card">
  <div class="label">Hypothetical profit</div>
  <div class="small">Running total if you had bought one contract on the board’s Edge selections only. Minimum gap of ${(r.pnl.edge_min * 100).toFixed(0)} points, tight quote, no Vegas flag and positive value after fees.</div>
  ${legend(P2)}
  ${pnlChart}
  ${pnlTable}
</section>
<section class="card">
  <div class="label">Calibration</div>
  <div class="small">Each dot is a forecast range. On the diagonal means the model's percentages came true as often as it said. A bigger dot has more picks behind it; small ones bounce around a lot.</div>
  <div class="calwrap">${calibrationChart(r.calibration)}${calTable}</div>
</section>`;
}

export const RESULTS_CSS = `
:root{--s1:#2a78d6;--s2:#eb6834;--s3:#1baf7a;--s4:#8b5cf6;--s5:#78716c;--s6:#c99a0e;--s7:#0e9fae;--s8:#d6409f;--s9:#9a6b3f;--s10:#5b6bd6;--grid:#e1e0d9;--axis:#c3c2b7;--tick:#898781}
@media (prefers-color-scheme:dark){:root{--s1:#3987e5;--s2:#d95926;--s3:#199e70;--s4:#a78bfa;--s5:#a8a29e;--s6:#e0b43a;--s7:#2cc0cf;--s8:#ec6cbf;--s9:#c08b5c;--s10:#8b97ef;--grid:#2c2c2a;--axis:#383835}}
h2.sec{font-size:19px;letter-spacing:-.01em;margin:32px 0 12px;display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px}h2.sec .small{font-weight:400}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:16px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.tl{font-size:12px;color:var(--muted)}.tv{font-size:28px;font-weight:700;letter-spacing:-.01em;font-variant-numeric:tabular-nums;margin:2px 0}.ts{font-size:12px;color:var(--muted)}
.tile.lead{border-color:var(--s1);box-shadow:0 0 0 1px var(--s1)}
.pos{color:var(--ok)}.neg{color:var(--bad)}td.num,th.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.vtag{font-size:11px;font-weight:400;color:var(--muted);margin-left:4px}
.vs{margin-top:10px}.vr{display:grid;grid-template-columns:130px minmax(120px,1fr) 64px minmax(0,270px);gap:2px 14px;align-items:center;padding:7px 0;border-bottom:1px solid var(--line);font-size:13px}
.vr:last-child{border-bottom:0}.vr.vax{padding:0 0 2px;border:0}.vaxl{display:flex;justify-content:space-between;font-size:11px;color:var(--muted)}
.vn{font-weight:500}.vr.main .vn{font-weight:700}.vv{text-align:right;font-weight:650;font-variant-numeric:tabular-nums}.vg{color:var(--muted);font-size:12px}
.vt{position:relative;height:18px}.vt::before{content:"";position:absolute;left:0;right:0;top:8px;height:2px;border-radius:1px;background:var(--grid)}
.vt .z{position:absolute;left:50%;top:1px;width:2px;height:16px;margin-left:-1px;background:var(--s2);border-radius:1px}
.vt .rg{position:absolute;top:6px;height:6px;border-radius:3px;background:var(--s1);opacity:.3}
.vt .d{position:absolute;top:3px;width:12px;height:12px;margin-left:-6px;border-radius:50%;background:var(--s1);box-shadow:0 0 0 2px var(--card)}
.vr.vegas .rg,.vr.vegas .d{background:var(--s3)}.vr.other .rg,.vr.other .d{background:var(--tick)}.vr.read .d,.vr.other .d,.vr.vegas .d{width:10px;height:10px;margin-left:-5px;top:4px}
details.vmore .vs{margin-top:4px}
.wkwrap{overflow-x:auto;margin-top:10px}table.wk tr.thin td{color:var(--muted)}table.wk td,table.wk th,table.cal td,table.cal th{padding:6px 8px}
.calwrap{display:grid;grid-template-columns:minmax(0,340px) minmax(0,1fr);gap:8px 32px;align-items:center}
@media (max-width:760px){.calwrap{grid-template-columns:1fr}.vr{grid-template-columns:1fr auto}.vr .vt,.vr .vg,.vr .vaxl{grid-column:1/-1}.vr.vax>div:not(.vaxl){display:none}.vn{grid-row:1}.vv{grid-row:1}}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;margin:10px 0 4px;font-size:13px;color:var(--muted)}
.legend i{display:inline-block;width:14px;height:3px;border-radius:2px;margin-right:6px;vertical-align:middle}
.legend .faint{opacity:.55}.legend .strong{color:var(--ink);font-weight:600}.legend .strong i{height:5px}
svg.chart{width:100%;height:auto;display:block;margin-top:4px;overflow:visible}svg.calib{max-width:340px}
.chart .grid{stroke:var(--grid);stroke-width:1}.chart .base{stroke:var(--axis);stroke-width:1}
.chart .ref{stroke:var(--axis);stroke-width:1.5}
.chart .tick{fill:var(--tick);font-size:11px;font-variant-numeric:tabular-nums}
.chart .ring{stroke:var(--card);stroke-width:2}
.chart .hit,.chart .hitc{fill:transparent;cursor:crosshair}
.chart .xhair{stroke:var(--axis);stroke-width:1;visibility:hidden}
.legend.toggles{align-items:center}
.legend .lg{font:inherit;font-size:13px;color:inherit;background:none;border:1px solid transparent;border-radius:999px;padding:2px 8px;cursor:pointer}
.legend .lg:hover{border-color:var(--line)}.legend .lg.off{opacity:.35;text-decoration:line-through}
.legend .lg.strong{color:var(--ink);font-weight:600}.legend .lg.strong i{height:5px}.legend .lg.faint{opacity:.6}.legend .lg.faint.off{opacity:.3}
.legend .lgq{display:inline-flex;flex-wrap:wrap;gap:4px;margin-left:auto;background:var(--soft);border-radius:10px;padding:3px}.legend .lgset{font:inherit;font-size:12px;color:var(--muted);background:none;border:0;border-radius:8px;padding:4px 10px;cursor:pointer}
.legend .lgset:hover{color:var(--ink)}.legend .lgset.on{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgba(16,24,40,.12)}.chart .ser.gone{display:none}
.chart.ph{cursor:crosshair}.chart .ser{transition:opacity .12s}.chart.hl .ser{opacity:.12}.chart.hl .ser.on{opacity:1}
.chart.hl .ser.on polyline{stroke-width:4;stroke-opacity:1}.chart.hl .ser.on circle{fill-opacity:1}.chart .pt.cur{r:7}
details{margin-top:8px;font-size:13px}summary{cursor:pointer;color:var(--muted)}
details table{margin-top:6px}
@media (max-width:600px){svg.chart:not(.calib) .tick{font-size:20px}.chart polyline{vector-effect:non-scaling-stroke}
.legend .lgq{margin-left:0;width:100%}#tip{max-width:220px}}
#tip{position:fixed;pointer-events:none;background:var(--ink);color:var(--card);font-size:12px;line-height:1.4;padding:6px 8px;border-radius:6px;white-space:pre;z-index:10;display:none;max-width:280px}
`;

export const RESULTS_JS = `
(function(){var tip=document.getElementById('tip');if(!tip)return;
function hide(){tip.style.display='none';document.querySelectorAll('.xhair').forEach(function(l){l.style.visibility='hidden'});}
function show(e){var t=e.target.closest&&e.target.closest('[data-tip]');
if(!t){hide();return;}tip.textContent=t.getAttribute('data-tip');tip.style.display='block';
var x=e.clientX+14,y=e.clientY+14;if(x+tip.offsetWidth>innerWidth-8)x=e.clientX-tip.offsetWidth-14;if(y+tip.offsetHeight>innerHeight-8)y=e.clientY-tip.offsetHeight-14;
tip.style.left=x+'px';tip.style.top=y+'px';
var svg=t.ownerSVGElement,xh=svg&&svg.querySelector('.xhair'),dx=t.getAttribute('data-x');
if(xh&&dx){xh.setAttribute('x1',dx);xh.setAttribute('x2',dx);xh.style.visibility='visible';}}
document.addEventListener('pointermove',show);document.addEventListener('pointerdown',show);
document.addEventListener('pointerleave',function(e){if(e.pointerType!=='touch')hide()});
// Point charts: highlight the one line nearest the pointer and show only its value.
// Legend toggles: click a name to hide/show its line; quick sets; remembered per browser.
document.querySelectorAll('.legend.toggles').forEach(function(lg){var card=lg.closest('section')||document,svg=card.querySelector('svg.chart.ph');if(!svg)return;
var KEY='tracker-lines-2',hidden=null;try{hidden=JSON.parse(localStorage.getItem(KEY)||'null')}catch(e){}
function setOf(set){var h={};lg.querySelectorAll('.lg').forEach(function(x){var k=x.dataset.k,mkt=k==='Kalshi'||k==='Vegas';
if(set==='current'&&!mkt&&!x.dataset.cur)h[k]=1;if(set==='read'&&!mkt&&!x.dataset.read)h[k]=1});return h;}
function sig(h){return Object.keys(h).sort().join('|');}
if(!hidden||typeof hidden!=='object')hidden=setOf(lg.querySelector('.lgset[data-set=read]')?'read':'all');
function apply(){var now=sig(hidden),hit=false;lg.querySelectorAll('.lgset').forEach(function(b){var on=!hit&&sig(setOf(b.dataset.set))===now;if(on)hit=true;b.classList.toggle('on',on)});lg.querySelectorAll('.lg').forEach(function(b){var off=!!hidden[b.dataset.k];b.classList.toggle('off',off);b.setAttribute('aria-pressed',off?'false':'true')});
svg.querySelectorAll('.ser[data-k]').forEach(function(g){g.classList.toggle('gone',!!hidden[g.dataset.k])});try{localStorage.setItem(KEY,JSON.stringify(hidden))}catch(e){}}
lg.querySelectorAll('.lg').forEach(function(b){b.addEventListener('click',function(){var k=b.dataset.k;if(hidden[k])delete hidden[k];else hidden[k]=1;apply()})});
lg.querySelectorAll('.lgset').forEach(function(b){b.addEventListener('click',function(){hidden=setOf(b.dataset.set);apply()})});
apply();});
document.querySelectorAll('svg.chart.ph').forEach(function(svg){
function clear(){svg.classList.remove('hl');svg.querySelectorAll('.ser.on').forEach(function(g){g.classList.remove('on')});svg.querySelectorAll('.pt.cur').forEach(function(c){c.classList.remove('cur')});tip.style.display='none';}
function near(e){e.stopPropagation();var m=svg.getScreenCTM();if(!m)return;var pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;var q=pt.matrixTransform(m.inverse());
var best=null,bd=1e9;svg.querySelectorAll('.ser:not(.gone) .pt').forEach(function(c){var dx=c.cx.baseVal.value-q.x,dy=c.cy.baseVal.value-q.y,d=dx*dx+dy*dy;if(d<bd){bd=d;best=c}});
var lim=e.pointerType==='touch'?60:28;if(!best||bd>lim*lim){clear();return;}
clear();svg.classList.add('hl');best.parentNode.classList.add('on');best.classList.add('cur');
tip.textContent=best.getAttribute('data-ptip');tip.style.display='block';var x=e.clientX+14,y=e.clientY+14;if(x+tip.offsetWidth>innerWidth-8)x=e.clientX-tip.offsetWidth-14;if(y+tip.offsetHeight>innerHeight-8)y=e.clientY-tip.offsetHeight-14;tip.style.left=x+'px';tip.style.top=y+'px';}
svg.addEventListener('pointermove',near);svg.addEventListener('pointerdown',near);
svg.addEventListener('pointerleave',function(e){if(e.pointerType!=='touch')clear()});});
})();
`;
