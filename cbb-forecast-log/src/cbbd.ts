/**
 * CollegeBasketballData (api.collegebasketballdata.com) client. GET only, Bearer key.
 *
 * - Key: CBBD_API_KEY, else CFBD_API_KEY (one Patreon account can hold both products).
 * - Budget: CBB and CFB share one monthly allowance, so every run has a hard cap (CBBD_MAX_CALLS,
 *   default 400). Hitting it throws; backfill is resumable (sync_done), so the next run continues.
 * - Cache: responses for windows that ended more than 3 days ago are cached under data/cache/cbbd/
 *   and never fetched twice (finished games do not change). Current data is always fetched fresh.
 * - Every response is validated (zod) for the fields we break out; the full row is kept as raw JSON.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CACHE_DIR } from './paths';

export const BASE_URL = 'https://api.collegebasketballdata.com';
const TIMEOUT_MS = 60_000;
const SPACING_MS = 250;

export class BudgetExceeded extends Error {}

export interface ClientOptions {
  key?: string;
  maxCalls?: number;
  cacheDir?: string | null;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export class Cbbd {
  calls = 0;
  cacheHits = 0;
  private readonly key: string;
  private readonly maxCalls: number;
  private readonly cacheDir: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private last = 0;

  constructor(opts: ClientOptions = {}) {
    const key = opts.key ?? process.env.CBBD_API_KEY ?? process.env.CFBD_API_KEY;
    if (!key) throw new Error('Missing CBBD_API_KEY (or CFBD_API_KEY) in .env');
    this.key = key;
    this.maxCalls = opts.maxCalls ?? Number(process.env.CBBD_MAX_CALLS ?? 400);
    this.cacheDir = opts.cacheDir === undefined ? path.join(CACHE_DIR, 'cbbd') : opts.cacheDir;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** GET path?query. `cache: true` only for data that can no longer change. */
  async get(pathname: string, query: Record<string, string | number | undefined> = {}, cache = false): Promise<unknown> {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
    const url = `${BASE_URL}${pathname}${qs.size ? `?${qs}` : ''}`;
    const file = cache && this.cacheDir ? path.join(this.cacheDir, `${crypto.createHash('sha1').update(url).digest('hex')}.json`) : null;
    if (file && fs.existsSync(file)) {
      this.cacheHits += 1;
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    for (let attempt = 1; ; attempt++) {
      if (this.calls >= this.maxCalls) throw new BudgetExceeded(`call budget for this run (${this.maxCalls}) used up; run again to continue (CBBD_MAX_CALLS raises it)`);
      const wait = this.last + SPACING_MS - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.last = Date.now();
      this.calls += 1;
      let res: Response;
      try {
        res = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (e) {
        if (attempt < 3) {
          await this.sleep(2000 * attempt);
          continue;
        }
        throw new Error(`GET ${pathname} failed: ${(e as Error).message}`);
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        await this.sleep(5000 * attempt);
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new Error(`GET ${pathname}: HTTP ${res.status}. Check CBBD_API_KEY (and that your Patreon tier includes this endpoint). ${(await res.text()).slice(0, 200)}`);
      if (!res.ok) throw new Error(`GET ${pathname}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      const body = await res.json();
      if (file) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(body));
      }
      return body;
    }
  }

  async list<T>(schema: z.ZodType<T>, pathname: string, query: Record<string, string | number | undefined> = {}, cache = false): Promise<{ parsed: T[]; raw: unknown[] }> {
    const body = await this.get(pathname, query, cache);
    const raw = z.array(z.unknown()).parse(body);
    const parsed = raw.map((r, i) => {
      const p = schema.safeParse(r);
      if (!p.success) throw new Error(`${pathname} row ${i} failed validation: ${p.error.issues.slice(0, 3).map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}`);
      return p.data;
    });
    return { parsed, raw };
  }
}

// ---- Validation schemas: only the fields this project breaks out; everything else rides in raw. ----
const num = z.number().nullable();
const int = z.number().int().nullable();

export const InfoSchema = z.object({
  patronLevel: z.number(),
  tierName: z.string(),
  monthlyLimit: num,
  remainingCalls: num,
  usedCalls: num,
  resetAt: z.string(),
  sharedPool: z.boolean(),
  products: z.array(z.string()),
});

export const ConferenceSchema = z.object({ id: z.number().int(), name: z.string(), abbreviation: z.string().nullable(), shortName: z.string().nullable() });

export const TeamSchema = z.object({
  id: z.number().int(),
  school: z.string(),
  mascot: z.string().nullable(),
  abbreviation: z.string().nullable(),
  displayName: z.string().nullable(),
  currentVenue: z.string().nullable(),
  currentCity: z.string().nullable(),
  currentState: z.string().nullable(),
  conferenceId: int,
  conference: z.string().nullable(),
});

export const GameSchema = z.object({
  id: z.number().int(),
  season: z.number().int(),
  seasonType: z.string(),
  startDate: z.string(),
  startTimeTbd: z.boolean(),
  neutralSite: z.boolean(),
  conferenceGame: z.boolean(),
  gameType: z.string().nullable(),
  tournament: z.string().nullable(),
  status: z.string(),
  homeTeamId: z.number().int(),
  homeTeam: z.string(),
  homeConference: z.string().nullable(),
  homeSeed: int,
  homePoints: int,
  homeTeamEloStart: num,
  homeTeamEloEnd: num,
  awayTeamId: z.number().int(),
  awayTeam: z.string(),
  awayConference: z.string().nullable(),
  awaySeed: int,
  awayPoints: int,
  awayTeamEloStart: num,
  awayTeamEloEnd: num,
  venue: z.string().nullable(),
});

const BoxStats = z.object({
  possessions: num,
  rating: num,
  points: z.object({ total: int }),
  fourFactors: z.object({ freeThrowRate: num, offensiveReboundPct: num, turnoverRatio: num, effectiveFieldGoalPct: num }),
});

export const GameTeamSchema = z.object({
  gameId: z.number().int(),
  season: z.number().int(),
  teamId: z.number().int(),
  team: z.string(),
  opponentId: z.number().int(),
  isHome: z.boolean(),
  pace: num,
  teamStats: BoxStats,
});

export const GamePlayersSchema = z.object({
  gameId: z.number().int(),
  season: z.number().int(),
  teamId: z.number().int(),
  players: z.array(z.object({ athleteId: z.number().int(), name: z.string(), starter: z.boolean().nullable().optional(), minutes: num.optional(), points: int.optional() })),
});

export const GameLinesSchema = z.object({
  gameId: z.number().int(),
  lines: z.array(z.object({ provider: z.string(), spread: num, overUnder: num, homeMoneyline: num, awayMoneyline: num, spreadOpen: num, overUnderOpen: num })),
});

export const RatingHistorySchema = z.object({
  season: z.number().int(),
  date: z.string(),
  teamId: z.number().int(),
  team: z.string(),
  series: z.string(),
  games: z.number().int(),
  offensiveRating: num,
  defensiveRating: num,
  netRating: num,
  srs: num,
  rankings: z.object({ net: int }),
});

export const AdjustedSchema = z.object({ season: z.number().int(), teamId: z.number().int(), team: z.string(), netRating: z.number() });
export const SrsSchema = z.object({ season: z.number().int(), teamId: z.number().int(), team: z.string(), rating: z.number() });
export const EloSchema = z.object({ season: z.number().int(), teamId: z.number().int(), team: z.string(), elo: num });

export const TeamSeasonSchema = z.object({
  season: z.number().int(),
  teamId: z.number().int(),
  team: z.string(),
  games: z.number().int(),
  wins: z.number().int(),
  losses: z.number().int(),
  pace: num,
});

export const PlayerSeasonSchema = z.object({ season: z.number().int(), teamId: z.number().int(), athleteId: z.number().int(), name: z.string() });

export const RankingSchema = z.object({
  season: z.number().int(),
  seasonType: z.string(),
  week: z.number().int(),
  pollType: z.string(),
  pollDate: z.string().nullable(),
  teamId: z.number().int(),
  team: z.string(),
  ranking: int,
  points: int,
  firstPlaceVotes: int,
});
