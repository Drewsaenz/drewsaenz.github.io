import { z } from 'zod';
import { loadKalshiConfig, writeConfig, type KalshiConfig } from '../config';
import { log } from '../log';
import { resolveTeam, suggestTeams } from '../teams';
import type { GameRow } from '../types';
import { getJson } from '../util/http';

// READ-ONLY. v1 holds no Kalshi credentials and sends no auth headers.
// Do not add POST/PUT/DELETE, order placement, portfolio or auth code here.

const KalshiMarket = z
  .object({
    ticker: z.string(),
    event_ticker: z.string(),
    title: z.string(),
    subtitle: z.string().optional(),
    yes_sub_title: z.string().optional(),
    no_sub_title: z.string().optional(),
    status: z.string(),
    yes_bid: z.number().nullable().optional(),
    yes_ask: z.number().nullable().optional(),
    yes_bid_dollars: z.union([z.string(), z.number()]).nullable().optional(),
    yes_ask_dollars: z.union([z.string(), z.number()]).nullable().optional(),
    volume: z.number().nullable().optional(),
    open_interest: z.number().nullable().optional(),
    volume_fp: z.union([z.string(), z.number()]).nullable().optional(),
    open_interest_fp: z.union([z.string(), z.number()]).nullable().optional(),
    close_time: z.string().optional(),
    expected_expiration_time: z.string().optional(),
  })
  .passthrough();
export type KalshiMarket = z.infer<typeof KalshiMarket>;

const MarketsPage = z.object({ markets: z.array(KalshiMarket), cursor: z.string().nullable().optional() }).passthrough();
const SeriesResponse = z.object({ series: z.object({ ticker: z.string(), title: z.string() }).passthrough() }).passthrough();
const MarketResponse = z.object({ market: KalshiMarket }).passthrough();

export class KalshiClient {
  readonly cfg: KalshiConfig;

  constructor(cfg?: KalshiConfig) {
    this.cfg = cfg ?? loadKalshiConfig();
  }

  private async get(pathname: string, params: Record<string, string | number> = {}): Promise<unknown> {
    const qs = Object.entries(params)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    const url = `${this.cfg.base_url}${pathname}${qs ? `?${qs}` : ''}`;
    log.info(`Kalshi GET ${pathname}${qs ? '?' + qs : ''}`);
    return getJson(url);
  }

  /**
   * Read-only discovery: every series in a category whose title matches `pattern`,
   * with a few open markets each. Public GET endpoints, no auth (used by
   * `npm run kalshi:series` to look for college football spread markets).
   */
  async findSeries(pattern: RegExp, sampleIf: RegExp, category = 'Sports'): Promise<{ ticker: string; title: string; sample: { ticker: string; title: string }[] | null }[]> {
    const raw = (await this.get('/series', { category })) as { series?: { ticker: string; title: string }[] | null };
    const hits = (raw.series ?? []).filter((x) => pattern.test(x.title) || pattern.test(x.ticker));
    const out: { ticker: string; title: string; sample: { ticker: string; title: string }[] | null }[] = [];
    for (const sr of hits) {
      // Only fetch sample markets for the series asked about, one request per second (public rate limit).
      if (!sampleIf.test(sr.ticker) && !sampleIf.test(sr.title)) {
        out.push({ ticker: sr.ticker, title: sr.title, sample: null });
        continue;
      }
      await new Promise((r) => setTimeout(r, 1000));
      const m = (await this.get('/markets', { series_ticker: sr.ticker, status: 'open', limit: 5 })) as { markets?: { ticker: string; title?: string; subtitle?: string; yes_sub_title?: string }[] };
      out.push({ ticker: sr.ticker, title: sr.title, sample: (m.markets ?? []).map((x) => ({ ticker: x.ticker, title: [x.title, x.yes_sub_title ?? x.subtitle].filter(Boolean).join(' | ') })) });
    }
    return out;
  }

  /**
   * First-run check from CLAUDE.md: confirm the configured series ticker
   * really is the NCAAF game-winner series, then persist the confirmation.
   */
  async confirmSeries(): Promise<string> {
    if (this.cfg.series_confirmed) return this.cfg.series_ticker;
    const res = SeriesResponse.parse(await this.get(`/series/${this.cfg.series_ticker}`));
    const re = new RegExp(this.cfg.series_title_pattern, 'i');
    if (!re.test(res.series.title)) {
      throw new Error(`Kalshi series ${res.series.ticker} title "${res.series.title}" does not look like NCAAF; fix config/kalshi.json`);
    }
    writeConfig('kalshi.json', { ...this.cfg, series_confirmed: true });
    log.info(`Kalshi series confirmed: ${res.series.ticker} "${res.series.title}"`);
    return res.series.ticker;
  }

  async listMarkets(status = 'open'): Promise<KalshiMarket[]> {
    const all: KalshiMarket[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const params: Record<string, string | number> = { series_ticker: this.cfg.series_ticker, status, limit: this.cfg.page_size };
      if (cursor) params.cursor = cursor;
      const res = MarketsPage.parse(await this.get('/markets', params));
      all.push(...res.markets);
      if (!res.cursor) break;
      cursor = res.cursor;
    }
    return all;
  }

  async getMarket(ticker: string): Promise<KalshiMarket> {
    return MarketResponse.parse(await this.get(`/markets/${ticker}`)).market;
  }
}

/**
 * Best-effort price in cents. Kalshi's integer `yes_bid`/`yes_ask` cent fields
 * are being superseded by `yes_bid_dollars`/`yes_ask_dollars` (strings like
 * "0.4400"); prefer the cent field when it is a positive integer, else convert
 * the dollar field. Null when neither carries a usable quote.
 */
export function priceCents(cents: number | null | undefined, dollars: string | number | null | undefined): number | null {
  if (typeof cents === 'number' && Number.isInteger(cents) && cents > 0) return cents;
  if (dollars !== null && dollars !== undefined && dollars !== '') {
    const d = Number(dollars);
    if (Number.isFinite(d) && d > 0) return Math.round(d * 100);
  }
  return null;
}

function numberOrNull(primary: number | null | undefined, fallback: string | number | null | undefined): number | null {
  if (typeof primary === 'number' && Number.isFinite(primary)) return primary;
  if (fallback === null || fallback === undefined || fallback === '') return null;
  const n = Number(fallback);
  return Number.isFinite(n) ? n : null;
}

const MONTHS: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

/**
 * Kalshi game tickers encode the date after the series: KXNCAAFGAME-25OCT25TEXOU-TEX
 * -> 2025-10-25 (US Eastern calendar date). Returns null when absent.
 */
export function tickerDate(ticker: string): Date | null {
  const seg = ticker.split('-')[1] ?? '';
  const m = seg.match(/^(\d{2})([A-Z]{3})(\d{2})/);
  if (!m) return null;
  const month = MONTHS[m[2]];
  if (month === undefined) return null;
  // Noon ET ≈ 16:00-17:00 UTC; good enough as the centre of a ±36h window.
  return new Date(Date.UTC(2000 + Number(m[1]), month, Number(m[3]), 17, 0, 0));
}

export interface MappedMarket {
  ticker: string;
  game: GameRow;
  yes_team: string;
  yes_bid: number | null;
  yes_ask: number | null;
  volume: number | null;
  open_interest: number | null;
  close_utc: string | null;
}

/**
 * Map Kalshi markets to CFBD games by (yes team, kickoff date). Throws on any
 * market that cannot be mapped to exactly one game — never guess.
 *
 * One exception: a market with no CFBD game that is dated after `scopeEnd` (the
 * snapshot week's last kickoff; default the last game on the schedule) is out of
 * scope: a later week whose games CFBD has not listed yet (conference title games,
 * FCS playoffs) or a bowl. It is skipped with a warning so it cannot stop this
 * week's markets. A bad team name still fails, and so does a market inside the week.
 *
 * Second exception, only when the caller passes the week bound (2026-12-07): the team is a
 * real one but CFBD has no game for it within 4 days of the market's date. That is a game the
 * regular-season schedule does not carry (the Celebration Bowl sits inside Army-Navy week and
 * would have failed that week's snapshots). Skipped with its own warning. A market that is
 * only off by a day or two from a real game still fails.
 */
export function mapMarketsToGames(markets: KalshiMarket[], games: GameRow[], aliases: Record<string, string>, warn: (msg: string) => void = () => {}, scopeEnd?: number): MappedMarket[] {
  const out: MappedMarket[] = [];
  const problems: string[] = [];
  const beyond: string[] = [];
  const noGame: string[] = [];
  const WINDOW_MS = 36 * 3_600_000;
  const NO_GAME_MS = 4 * 24 * 3_600_000;
  const lastKickoff = scopeEnd ?? (games.length > 0 ? Math.max(...games.map((g) => Date.parse(g.kickoff_utc))) : -Infinity);
  const known = new Set<string>();
  for (const g of games) {
    known.add(g.home_team);
    known.add(g.away_team);
  }

  for (const m of markets) {
    const rawTeam = (m.yes_sub_title ?? '').trim();
    if (!rawTeam) {
      problems.push(`${m.ticker}: no yes_sub_title`);
      continue;
    }
    const team = resolveTeam(rawTeam, aliases);
    const anchor = tickerDate(m.ticker) ?? (m.close_time ? new Date(m.close_time) : null);
    if (!anchor) {
      problems.push(`${m.ticker}: no date in ticker or close_time`);
      continue;
    }
    const candidates = games.filter(
      (g) => (g.home_team === team || g.away_team === team) && Math.abs(Date.parse(g.kickoff_utc) - anchor.getTime()) <= WINDOW_MS,
    );
    if (candidates.length === 0 && known.has(team) && anchor.getTime() - lastKickoff > WINDOW_MS) {
      beyond.push(m.ticker);
      continue;
    }
    if (candidates.length === 0 && known.has(team) && scopeEnd !== undefined) {
      const near = games.some((g) => (g.home_team === team || g.away_team === team) && Math.abs(Date.parse(g.kickoff_utc) - anchor.getTime()) <= NO_GAME_MS);
      if (!near) {
        noGame.push(m.ticker);
        continue;
      }
    }
    if (candidates.length !== 1) {
      let hint = '';
      if (candidates.length === 0) {
        const names = new Set<string>();
        for (const g of games) {
          names.add(g.home_team);
          names.add(g.away_team);
        }
        const close = names.has(team) ? [] : suggestTeams(rawTeam, names);
        hint = names.has(team)
          ? ' (team name is fine; no CFBD game for it within 36h of that date)'
          : ` (not a CFBD team name; add a "kalshi" alias in config/team-aliases.json${close.length ? `, closest: ${close.map((c) => `"${c}"`).join(', ')}` : ''})`;
      }
      problems.push(`${m.ticker}: yes team "${rawTeam}"${team !== rawTeam ? ` -> "${team}"` : ''} matched ${candidates.length} CFBD games near ${anchor.toISOString().slice(0, 10)}${hint}`);
      continue;
    }
    out.push({
      ticker: m.ticker,
      game: candidates[0],
      yes_team: team,
      yes_bid: priceCents(m.yes_bid, m.yes_bid_dollars),
      yes_ask: priceCents(m.yes_ask, m.yes_ask_dollars),
      volume: numberOrNull(m.volume, m.volume_fp),
      open_interest: numberOrNull(m.open_interest, m.open_interest_fp),
      close_utc: m.close_time ? new Date(m.close_time).toISOString() : null,
    });
  }
  if (beyond.length > 0) {
    warn(`Kalshi: skipped ${beyond.length} market(s) dated after this week's last game with no CFBD game yet (out of scope): ${beyond.slice(0, 6).join(', ')}${beyond.length > 6 ? ', ...' : ''}`);
  }
  if (noGame.length > 0) {
    warn(`Kalshi: skipped ${noGame.length} market(s) for a team with no CFBD game within 4 days of the market date (a game the regular-season schedule does not carry): ${noGame.slice(0, 6).join(', ')}${noGame.length > 6 ? ', ...' : ''}`);
  }
  if (problems.length > 0) {
    throw new Error(`Kalshi: ${problems.length} unmapped market(s):\n  ${problems.join('\n  ')}`);
  }
  return out;
}
