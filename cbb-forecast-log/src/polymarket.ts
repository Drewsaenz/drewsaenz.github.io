/**
 * Polymarket game-winner prices, read-only, from the public Gamma API (no key, GET only).
 *
 * A second market to score against, next to Kalshi. Nothing here can place an order or sign in; the trading code in
 * ~/Projects/kalshi is not used. This file imports nothing, so cfb-forecast-log reads it too
 * (../cbb-forecast-log/src/polymarket): each project passes its own team-name resolver.
 *
 * Polymarket is never a reason to lose a snapshot: a failed fetch or an unmatched event is a warning and the
 * poly_* columns stay NULL.
 */
export const GAMMA_BASE = 'https://gamma-api.polymarket.com';
/** Gamma `series_id` per sport (GET /sports, checked 2026-12-12). */
export const POLY_SERIES = { cbb: 10470, cfb: 12756 } as const;
/** A mid is kept only when both sides are quoted and no wider apart than this (dollars). */
export const MAX_SPREAD = 0.1;

export interface PolyEvent {
  slug: string;
  start_utc: string;
  /** Outcome names in Polymarket's order; bid/ask are for the first. */
  teams: [string, string];
  bid: number | null;
  ask: number | null;
  volume: number | null;
}

type Json = Record<string, unknown>;
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null);

/** One Gamma event -> its moneyline quote, or null when it is not a two-team game with a moneyline market. */
export function parseEvent(e: Json): PolyEvent | null {
  const markets = Array.isArray(e.markets) ? (e.markets as Json[]) : [];
  const ml = markets.find((m) => m.sportsMarketType === 'moneyline' && m.closed !== true);
  const start = typeof e.startTime === 'string' ? e.startTime : typeof e.endDate === 'string' ? e.endDate : null;
  if (!ml || typeof e.slug !== 'string' || !start || Number.isNaN(Date.parse(start))) return null;
  let outcomes: unknown;
  try {
    outcomes = typeof ml.outcomes === 'string' ? JSON.parse(ml.outcomes) : ml.outcomes;
  } catch {
    return null;
  }
  if (!Array.isArray(outcomes) || outcomes.length !== 2 || outcomes.some((o) => typeof o !== 'string' || !o)) return null;
  const bid = num(ml.bestBid);
  const ask = num(ml.bestAsk);
  const ok = (x: number | null) => (x !== null && x > 0 && x < 1 ? x : null);
  return { slug: e.slug, start_utc: new Date(start).toISOString(), teams: [outcomes[0] as string, outcomes[1] as string], bid: ok(bid), ask: ok(ask), volume: num(ml.volumeNum) };
}

/** Open events of one series whose game falls in [from, to]. Pages of 100, one request a second, at most 20 pages. */
export async function listPolyEvents(seriesId: number, fromIso: string, toIso: string, fetchImpl: typeof fetch = fetch): Promise<PolyEvent[]> {
  const out: PolyEvent[] = [];
  for (let page = 0; page < 20; page++) {
    const url = `${GAMMA_BASE}/events?series_id=${seriesId}&closed=false&limit=100&offset=${page * 100}&end_date_min=${encodeURIComponent(fromIso)}&end_date_max=${encodeURIComponent(toIso)}`;
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Polymarket HTTP ${res.status}`);
    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) throw new Error('Polymarket: events response is not a list');
    for (const e of body) {
      const p = parseEvent(e as Json);
      if (p) out.push(p);
    }
    if (body.length < 100) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return out;
}

/** "North Carolina Tar Heels" -> the school: the name itself, else the longest leading part the resolver knows (drops up to 3 mascot words). */
export function polyTeam(name: string, resolve: (s: string) => string | null): string | null {
  const words = name.trim().split(/\s+/);
  for (let drop = 0; drop <= Math.min(3, words.length - 1); drop++) {
    const hit = resolve(words.slice(0, words.length - drop).join(' '));
    if (hit) return hit;
  }
  return null;
}

export interface PolyGame {
  game_id: number;
  start_utc: string;
  home_team: string;
  away_team: string;
}
export interface PolyQuote {
  slug: string;
  first_team: string; // school the bid/ask are for
  bid: number | null;
  ask: number | null;
  volume: number | null;
}

/**
 * Attach events to stored games: both names must resolve to the two teams of one game that starts within 36 hours of
 * the event. Anything else is left out and counted, never guessed.
 */
export function mapPolyEvents(events: PolyEvent[], games: PolyGame[], resolve: (s: string) => string | null): { quotes: Map<number, PolyQuote>; unmatched: string[] } {
  const byPair = new Map<string, PolyGame[]>();
  for (const g of games) {
    const k = [g.home_team, g.away_team].sort().join('|');
    byPair.set(k, [...(byPair.get(k) ?? []), g]);
  }
  const quotes = new Map<number, PolyQuote>();
  const unmatched: string[] = [];
  for (const e of events) {
    const a = polyTeam(e.teams[0], resolve);
    const b = polyTeam(e.teams[1], resolve);
    const cands = a && b && a !== b ? (byPair.get([a, b].sort().join('|')) ?? []).filter((g) => Math.abs(Date.parse(g.start_utc) - Date.parse(e.start_utc)) <= 36 * 3_600_000) : [];
    if (cands.length !== 1) {
      unmatched.push(e.slug);
      continue;
    }
    quotes.set(cands[0].game_id, { slug: e.slug, first_team: a!, bid: e.bid, ask: e.ask, volume: e.volume });
  }
  return { quotes, unmatched };
}

/** The quote from one team's side, in cents, with a mid when the market is tight enough to mean something. */
export function polyPrice(q: PolyQuote | undefined, yesTeam: string): { poly_bid: number | null; poly_ask: number | null; poly_mid: number | null; poly_slug: string | null } {
  if (!q) return { poly_bid: null, poly_ask: null, poly_mid: null, poly_slug: null };
  const first = yesTeam === q.first_team;
  const bid = first ? q.bid : q.ask === null ? null : 1 - q.ask;
  const ask = first ? q.ask : q.bid === null ? null : 1 - q.bid;
  const c = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 10);
  const mid = bid !== null && ask !== null && ask - bid <= MAX_SPREAD + 1e-9 ? Math.round(((bid + ask) / 2) * 10000) / 10000 : null;
  return { poly_bid: c(bid), poly_ask: c(ask), poly_mid: mid, poly_slug: q.slug };
}
