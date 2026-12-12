/**
 * Kalshi men's college basketball game markets. READ-ONLY: public GET endpoints, no credentials, no auth headers.
 * Do not add POST/PUT/DELETE, orders, portfolio or auth code here (CLAUDE.md hard rule).
 *
 * Series `KXNCAAMBGAME` ("Men's College Basketball Game", confirmed 2026-12-12): one market per team per game
 * ("Seattle wins"), the two mirror images of each other. Ticker KXNCAAMBGAME-26DEC15PEAYSEA-SEA; markets open about
 * three days before the game. `yes_sub_title` is the team name, which differs from CBBD's school name for about one
 * team in five (mostly "St." for "State"); config/team-aliases.json holds the rest.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ROOT } from './paths';

export const KALSHI_BASE = 'https://api.elections.kalshi.com/trade-api/v2';
export const SERIES = 'KXNCAAMBGAME';

const Dollars = z.union([z.string(), z.number()]).nullable().optional();
export const MarketSchema = z
  .object({
    ticker: z.string(),
    event_ticker: z.string(),
    title: z.string(),
    yes_sub_title: z.string(),
    status: z.string(),
    yes_bid_dollars: Dollars,
    yes_ask_dollars: Dollars,
    close_time: z.string().optional(),
    occurrence_datetime: z.string().nullable().optional(),
    expected_expiration_time: z.string().optional(),
  })
  .passthrough();
export type Market = z.infer<typeof MarketSchema>;
const Page = z.object({ markets: z.array(MarketSchema), cursor: z.string().nullable().optional() });

/** Price in whole cents from Kalshi's dollar strings ("0.5400" -> 54); null when absent. */
export function cents(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v) * 100);
  return Number.isFinite(n) ? n : null;
}

export async function listOpenMarkets(fetchImpl: typeof fetch = fetch): Promise<Market[]> {
  const out: Market[] = [];
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const url = `${KALSHI_BASE}/markets?series_ticker=${SERIES}&status=open&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await fetchImpl(url, { headers: { 'User-Agent': 'cbb-forecast-log (personal research, read-only)', Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Kalshi GET /markets: HTTP ${res.status}`);
    const p = Page.parse(await res.json());
    out.push(...p.markets);
    if (!p.cursor || p.markets.length === 0) break;
    cursor = p.cursor;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return out;
}

/** The game date in the ticker, e.g. KXNCAAMBGAME-26DEC15PEAYSEA-SEA -> 2026-12-15 (the scheduled US date). */
export function tickerDate(ticker: string): string | null {
  const m = /-(\d{2})([A-Z]{3})(\d{2})/.exec(ticker);
  if (!m) return null;
  const mon = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'].indexOf(m[2]);
  return mon < 0 ? null : `20${m[1]}-${String(mon + 1).padStart(2, '0')}-${m[3]}`;
}

export function loadAliases(file = path.join(ROOT, 'config', 'team-aliases.json')): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { kalshi?: Record<string, string> };
  return j.kalshi ?? {};
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\bst\.?$/, 'state')
    .replace(/\bst\.\s/, 'state ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Kalshi team name -> CBBD school, or null. Order: alias, exact, normalized ("St." = State at the end). */
export function resolveTeam(name: string, schools: Iterable<string>, aliases: Record<string, string>): string | null {
  if (aliases[name]) return aliases[name];
  const list = [...schools];
  if (list.includes(name)) return name;
  const n = norm(name);
  const hits = list.filter((s) => norm(s) === n);
  return hits.length === 1 ? hits[0] : null;
}

export interface GameRef {
  game_id: number;
  start_utc: string;
  home_team: string;
  away_team: string;
}

export interface Mapped {
  market: Market;
  game: GameRef;
  yes_team: string;
}

/**
 * Map markets to CBBD games: both teams resolved, a stored game between them whose US Eastern date is the ticker date
 * (one day either way, for a moved tip). A market whose teams resolve but has no game is a non-D1 or unlisted game and is
 * skipped with a warning when one side is not a stored team; anything else unmapped fails the run (no guessing).
 */
export function mapMarkets(markets: Market[], games: GameRef[], teams: Set<string>, aliases: Record<string, string>, warn: (s: string) => void): Mapped[] {
  const byEvent = new Map<string, Market[]>();
  for (const m of markets) byEvent.set(m.event_ticker, [...(byEvent.get(m.event_ticker) ?? []), m]);
  const etDate = (iso: string) => new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(0, 10);
  const out: Mapped[] = [];
  const problems: string[] = [];
  for (const [event, ms] of byEvent) {
    const names = ms.map((m) => m.yes_sub_title);
    const resolved = names.map((n) => resolveTeam(n, teams, aliases));
    const date = tickerDate(event);
    if (resolved.some((r) => r === null)) {
      const unknown = names.filter((_, i) => resolved[i] === null);
      // A team CBBD does not carry as Division I (Allen, Bryan College): no ratings, nothing to forecast.
      if (resolved.some((r) => r !== null)) warn(`skip ${event}: ${unknown.join(', ')} is not a Division I team in CBBD (or needs an alias)`);
      else problems.push(`${event}: neither ${names.join(' / ')} resolves to a CBBD team`);
      continue;
    }
    const [a, b] = resolved as string[];
    const cands = games.filter((g) => ((g.home_team === a && g.away_team === b) || (g.home_team === b && g.away_team === a)) && date !== null && Math.abs(Date.parse(etDate(g.start_utc)) - Date.parse(date)) <= 86_400_000);
    if (cands.length !== 1) {
      problems.push(`${event}: ${cands.length} CBBD games for ${a} vs ${b} around ${date}`);
      continue;
    }
    ms.forEach((m, i) => out.push({ market: m, game: cands[0], yes_team: resolved[i]! }));
  }
  if (problems.length) throw new Error(`unmapped Kalshi markets (add aliases to config/team-aliases.json):\n  ${problems.join('\n  ')}`);
  return out;
}
