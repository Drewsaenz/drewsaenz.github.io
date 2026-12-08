/**
 * Model v4 ("v4-avail"): v1-blend ratings, adjusted for who is actually
 * available on both teams and for recent coaching changes.
 *
 *   logit(p4) = logit(v1) + k * (lost(opponent) - lost(yes team))
 *   k = points_to_logit (logit per point of spread)
 *
 * lost(team), in points of spread, from the latest qualifying fact per player
 * (official availability reports, articles, shows), weighted by status:
 *   QB      the season pass-attempt leader only; qb.points, faded when he has
 *           already missed recent weeks (the ratings have partly absorbed it)
 *   RB      rb_points       x his share of team rushing yards
 *   WR/TE   receiver_points x his share of team receiving yards
 *   defense defense_points  x his share of team defensive impact
 *           (tackles + 2 TFL + 3 sacks + 2 passes defended)
 *   OL      ol_points_each per lineman, capped (no line stats exist)
 *   non-QB total capped at non_qb_cap
 * plus coach.head_coach_change_points when the head coach was fired or
 * replaced within coach.window_days (coordinator changes are listed, and
 * weighted by coordinator_change_points).
 *
 * Every number in config/model-v4.json is a prior, not a fit: there is no
 * history of availability reports to fit on yet. Changing one after v4 rows
 * exist means a new model_version.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Db } from '../db';
import { CONFIG_DIR } from '../paths';
import { clamp, sigmoid } from '../util/math';
import { nameTokens, resolveLoneSurnames, sameName, sameNameStrict, type NameMatch, type Starter } from './v2';
import { logit } from './v3';

export const ModelV4ConfigSchema = z.object({
  model_version: z.string().min(1),
  base_model_version: z.string().min(1),
  created_at: z.string(),
  points_to_logit: z.number().positive(),
  status_weights: z.record(z.string(), z.number().min(0).max(1)),
  lookback_days: z.number().positive(),
  min_confidence: z.number().min(0).max(1),
  qb: z.object({
    points: z.number().nonnegative(),
    min_starter_share: z.number().min(0).max(1),
    weeks_checked: z.number().int().min(0),
    fade_per_missed_week: z.number().min(0).max(1),
    min_fade: z.number().min(0).max(1),
  }),
  rb_points: z.number().nonnegative(),
  receiver_points: z.number().nonnegative(),
  defense_points: z.number().nonnegative(),
  ol_points_each: z.number().nonnegative(),
  ol_cap: z.number().nonnegative(),
  non_qb_cap: z.number().nonnegative(),
  coach: z.object({
    window_days: z.number().positive(),
    head_coach_change_points: z.number(),
    coordinator_change_points: z.number(),
  }),
  /**
   * v4.1+: how sources are layered. Absent (v4-avail) = the latest fact from
   * any source wins. Present: an official availability report posted since the
   * team's last game is the whole truth up to its posting time (players it
   * does not list are available); other facts count only if newer than that
   * report (or when there is no report) and only when at least
   * min_unofficial_sources different outlets agree.
   */
  sources: z
    .object({
      official_model: z.string().min(1),
      min_unofficial_sources: z.number().int().min(1),
      /**
       * v4.2+: a fact with no channel counts as its own outlet, keyed by the
       * site it came from. Absent (v4.1): every such fact shares one voice.
       */
      unnamed_outlet: z.literal('by_site').optional(),
      /**
       * v4.4+: news published within this many hours after the team's previous
       * kickoff is still about that game ("listed questionable for tonight",
       * posted in the first quarter), so the window for the next game opens
       * after it. Absent = the window opens at kickoff, as v4.1 to v4.3.
       */
      game_hours: z.number().nonnegative().optional(),
    })
    .optional(),
  /**
   * v4.2+: 'strict' compares player names with sameNameStrict (teammates who
   * share a last name and an initial stay apart; a bare last name joins a full
   * name only when one player on file has it). Absent = sameName, as v4 to v5.1.
   */
  name_match: z.literal('strict').optional(),
  /**
   * v4.3+: the starting QB losing his job without being hurt (src/model/v43.ts).
   * bench_points x role weight, when min_sources outlets report it since the
   * team's previous game. Absent = benchings are not counted, as v4 to v4.2.
   */
  depth_chart: z
    .object({
      bench_points: z.number().nonnegative(),
      role_weights: z.object({ benched: z.number().min(0).max(1), competition: z.number().min(0).max(1) }),
      min_sources: z.number().int().min(1),
    })
    .optional(),
  /**
   * v4.4+: second revision of the layering rules (audit 2026-12-07). Absent = the
   * rules exactly as v4.1 to v4.3 ran them. With 2:
   *   - the status used is the most severe one more than half of the outlets
   *     support (v4.1 took the second most severe outlet, however many spoke);
   *   - shows and articles cannot lower an official Out, only a later report can;
   *   - a season-long status stated before the window is dropped once a later
   *     official report does not list the player Out, or enough outlets clear him;
   *   - one outlet with two statuses at the same instant counts as the more severe;
   *   - a coaching change is dated by its first mention, and the head coach has
   *     to be the one changing (coachChanges, coachRoleStrict);
   *   - a January date belongs to the season that started the previous July;
   *   - v4.3's undecided-job fallback competes with a corroborated "starter" by time;
   *   - v5.1's fresh-news filter reads each outlet's latest word before the
   *     previous game, and an official report for that game is the whole truth.
   */
  rules: z.literal(2).optional(),
  clamp: z.tuple([z.number(), z.number()]),
  _note: z.string().optional(),
});
export type ModelV4Config = z.infer<typeof ModelV4ConfigSchema>;

/** config/model-v4.json (v4-avail) by default; pass 'model-v4.1.json' for v4.1-avail. */
export function loadModelV4Config(file = 'model-v4.json'): ModelV4Config {
  return ModelV4ConfigSchema.parse(JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8')));
}

// ------------------------------------------------------------ player importance

export interface StatRow {
  player: string;
  team: string;
  position: string | null;
  statType: string;
  stat: number;
}

export interface Importance {
  name: string;
  position: string | null;
  rush: number; // share of team rushing yards
  rec: number; // share of team receiving yards
  def: number; // share of team defensive impact
}

export type ImportanceIndex = Map<string, Importance[]>;

const key = (name: string) => nameTokens(name).join(' ');

/** The name comparison this config's version uses. */
export function nameMatcher(cfg: Pick<ModelV4Config, 'name_match'>): NameMatch {
  return cfg.name_match === 'strict' ? sameNameStrict : sameName;
}

/** Season stat rows (rushing, receiving, defensive) -> each player's share of his team's production. */
export function buildImportance(rush: StatRow[], rec: StatRow[], def: StatRow[]): ImportanceIndex {
  const players = new Map<string, Importance & { team: string }>();
  const get = (r: StatRow) => {
    const k = `${r.team}|${key(r.player)}`;
    let p = players.get(k);
    if (!p) {
      p = { team: r.team, name: r.player, position: r.position, rush: 0, rec: 0, def: 0 };
      players.set(k, p);
    }
    if (!p.position && r.position) p.position = r.position;
    return p;
  };
  const DEF_W: Record<string, number> = { TOT: 1, TFL: 2, SACKS: 3, PD: 2 };
  for (const r of rush) if (r.statType === 'YDS') get(r).rush += Math.max(0, r.stat);
  for (const r of rec) if (r.statType === 'YDS') get(r).rec += Math.max(0, r.stat);
  for (const r of def) if (DEF_W[r.statType]) get(r).def += Math.max(0, r.stat) * DEF_W[r.statType];
  const totals = new Map<string, { rush: number; rec: number; def: number }>();
  for (const p of players.values()) {
    const t = totals.get(p.team) ?? { rush: 0, rec: 0, def: 0 };
    t.rush += p.rush;
    t.rec += p.rec;
    t.def += p.def;
    totals.set(p.team, t);
  }
  const out: ImportanceIndex = new Map();
  for (const p of players.values()) {
    const t = totals.get(p.team)!;
    const row: Importance = { name: p.name, position: p.position, rush: t.rush ? p.rush / t.rush : 0, rec: t.rec ? p.rec / t.rec : 0, def: t.def ? p.def / t.def : 0 };
    if (!out.has(p.team)) out.set(p.team, []);
    out.get(p.team)!.push(row);
  }
  return out;
}

/**
 * A player's production shares. `match` defaults to sameName (v4 to v5.1): the
 * exact name, else the single loose hit. With sameNameStrict (v4.2+): the exact
 * name, else the single strict hit, else, because the stats feed and the roster
 * disagree on first names (Trey / Trevion Cooley), the single teammate with the
 * same last name and initial who also plays in the same position group.
 */
export function lookupImportance(index: ImportanceIndex, team: string, player: string, match: NameMatch = sameName, position: string | null = null): Importance | null {
  const list = index.get(team);
  if (!list) return null;
  const k = key(player);
  const exact = list.find((p) => key(p.name) === k);
  if (exact) return exact;
  const hits = list.filter((p) => match(player, p.name, true)); // a bare last name is fine here: only a single hit counts
  if (match !== sameNameStrict || hits.length > 0) return hits.length === 1 ? hits[0] : null;
  const group = positionGroup(position);
  if (group === 'OTHER' || nameTokens(player).length < 2) return null;
  const nick = list.filter((p) => sameName(player, p.name) && positionGroup(p.position) === group);
  return nick.length === 1 ? nick[0] : null;
}

export type Group = 'QB' | 'RB' | 'REC' | 'OL' | 'DEF' | 'OTHER';
export function positionGroup(pos: string | null | undefined): Group {
  const p = (pos ?? '').toUpperCase();
  if (p === 'QB') return 'QB';
  if (p === 'RB' || p === 'FB') return 'RB';
  if (p === 'WR' || p === 'TE') return 'REC';
  if (['OL', 'OT', 'OG', 'G', 'C', 'IOL'].includes(p)) return 'OL';
  if (['DL', 'DT', 'DE', 'NT', 'EDGE', 'EDG', 'LB', 'ILB', 'OLB', 'MLB', 'DB', 'CB', 'S', 'FS', 'SS', 'NCK', 'JCK', 'STR', 'DS'].includes(p)) return 'DEF';
  return 'OTHER';
}

// ------------------------------------------------------------ QB games missed

/**
 * Consecutive recent weeks (newest first) in which the team threw passes but
 * the starter had no attempts. `weeks` is newest-first passing ATT rows per week.
 */
export function weeksMissed(weeks: StatRow[][], team: string, starter: string, match: NameMatch = sameName): number {
  let missed = 0;
  for (const rows of weeks) {
    const mine = rows.filter((r) => r.team === team && r.statType === 'ATT');
    const teamAtt = mine.reduce((n, r) => n + r.stat, 0);
    if (teamAtt === 0) continue; // bye or no data
    const his = mine.filter((r) => key(r.player) === key(starter) || match(r.player, starter)).reduce((n, r) => n + r.stat, 0);
    if (his > 0) break;
    missed += 1;
  }
  return missed;
}

// ------------------------------------------------------------ facts

/** True for configs on the second revision of the layering rules (v4.4+). */
export const rev2 = (cfg: Pick<ModelV4Config, 'rules'>): boolean => cfg.rules === 2;

/**
 * July 1 of the season `atIso` belongs to. v4 to v4.3 use the calendar year, so
 * on January 1 every season-long fact drops out; with `football` (v4.4+) a date
 * before July belongs to the season that started the previous July.
 */
export function seasonStartIso(atIso: string, football = false): string {
  const d = new Date(atIso);
  const year = d.getUTCFullYear() - (football && d.getUTCMonth() < 6 ? 1 : 0);
  return `${year}-07-01T00:00:00.000Z`;
}

export interface PlayerStatus {
  player: string;
  position: string | null;
  status: string;
  weight: number;
  as_of: string;
  source: string | null;
  detail: string | null;
}

interface FactRow {
  source_url?: string | null;
  player: string;
  position: string | null;
  status: string;
  scope: string | null;
  as_of: string;
  detail: string | null;
  confidence: number | null;
  source_channel: string | null;
}

/**
 * Each player's availability for a team as of `atIso`. v4-avail: the latest
 * qualifying fact from any source (ties take the more severe). With
 * cfg.sources (v4.1+): see layeredStatuses.
 */
export function latestStatuses(db: Db, cfg: ModelV4Config, team: string, atIso: string): PlayerStatus[] {
  if (cfg.sources) return layeredStatuses(db, cfg, cfg.sources, team, atIso);
  const since = new Date(Date.parse(atIso) - cfg.lookback_days * 86_400_000).toISOString();
  const seasonStart = `${new Date(atIso).getUTCFullYear()}-07-01T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT player, position, status, scope, as_of, detail, confidence, source_channel FROM news_facts
        WHERE team = ? AND player IS NOT NULL AND COALESCE(position, '') <> 'coach' AND status <> 'unknown' AND COALESCE(game_ref, '') <> 'previous'
          AND as_of <= ? AND (as_of >= ? OR (scope = 'season' AND as_of >= ?))
          AND COALESCE(confidence, 0) >= ?
        ORDER BY as_of DESC`,
    )
    .all(team, atIso, since, seasonStart, cfg.min_confidence) as FactRow[];
  const w = (s: string) => cfg.status_weights[s] ?? 0;
  const groups: FactRow[][] = [];
  for (const r of rows) {
    const g = groups.find((x) => x[0].player === r.player || sameName(x[0].player, r.player));
    if (g) g.push(r);
    else groups.push([r]);
  }
  return groups.map((g) => {
    const latest = g.filter((r) => r.as_of === g[0].as_of);
    const pick = latest.reduce((a, b) => (w(b.status) > w(a.status) ? b : a));
    const position = g.find((r) => r.position && r.position !== 'unknown')?.position ?? pick.position;
    return { player: pick.player, position, status: pick.status, weight: w(pick.status), as_of: pick.as_of, source: pick.source_channel, detail: pick.detail };
  });
}

/** Rewrite bare last names in `rows` to the one full name (in rows or `also`) that carries them. */
function fullNames(rows: FactRow[], also: FactRow[] = []): void {
  const map = resolveLoneSurnames([...rows, ...also].map((r) => r.player));
  for (const r of rows) r.player = map.get(r.player) ?? r.player;
}

/** The outlet behind a fact that names no channel: its site, else the URL itself. */
export function siteOf(url: string | null | undefined): string {
  if (!url) return '?';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const groupByPlayer = <T extends { player: string }>(rows: T[], match: NameMatch = sameName): T[][] => {
  const groups: T[][] = [];
  for (const r of rows) {
    const g = groups.find((x) => x[0].player === r.player || match(x[0].player, r.player));
    if (g) g.push(r);
    else groups.push([r]);
  }
  return groups;
};

/**
 * v4.1 source layering. Official report first, then corroborated news.
 *   1. The latest official report for this team posted after its previous game
 *      and at or before `atIso` sets every listed player's status; anyone it
 *      does not list counts as available, whatever a show said earlier.
 *   2. Shows and articles count only when newer than that report (or for any
 *      team with no report), and only for a player at least
 *      `min_unofficial_sources` different outlets mention: the status used is
 *      the one that many outlets support (each outlet's latest word counts once).
 *      A corroborated post-report status overrides the report for that player.
 * v4.2 (name_match 'strict', sources.unnamed_outlet 'by_site'): names are
 * compared with sameNameStrict after bare last names are resolved against the
 * full names in this team's facts, and a fact with no channel is its own outlet.
 */
export function layeredStatuses(db: Db, cfg: ModelV4Config, src: NonNullable<ModelV4Config['sources']>, team: string, atIso: string): PlayerStatus[] {
  const r2 = rev2(cfg);
  const since = new Date(Date.parse(atIso) - cfg.lookback_days * 86_400_000).toISOString();
  const seasonStart = seasonStartIso(atIso, r2);
  const prev = (db.prepare(`SELECT MAX(kickoff_utc) AS k FROM games WHERE (home_team = ? OR away_team = ?) AND kickoff_utc < ?`).get(team, team, atIso) as { k: string | null }).k;
  const w = (s: string) => cfg.status_weights[s] ?? 0;
  const cols = `player, position, status, scope, as_of, detail, confidence, source_channel, source_url`;
  const match = nameMatcher(cfg);
  const base = `team = ? AND player IS NOT NULL AND COALESCE(position, '') <> 'coach' AND status <> 'unknown' AND COALESCE(game_ref, '') <> 'previous' AND as_of <= ?`;
  const outlet = (r: FactRow) => r.source_channel ?? (src.unnamed_outlet === 'by_site' ? siteOf(r.source_url) : '?');

  // 1. Official report.
  const official = db
    .prepare(`SELECT ${cols} FROM news_facts WHERE ${base} AND model = ? AND as_of > ? ORDER BY as_of DESC`)
    .all(team, atIso, src.official_model, prev ?? since) as FactRow[];
  if (cfg.name_match === 'strict') fullNames(official);
  const reportAt = official[0]?.as_of ?? null;
  const out = new Map<string, PlayerStatus>();
  for (const r of official.filter((x) => x.as_of === reportAt)) {
    const prior = [...out.values()].find((x) => match(x.player, r.player));
    if (prior && prior.weight >= w(r.status)) continue;
    if (prior) out.delete(prior.player);
    out.set(r.player, { player: r.player, position: r.position, status: r.status, weight: w(r.status), as_of: r.as_of, source: r.source_channel, detail: r.detail });
  }

  // 2. Corroborated shows and articles, newer than the report.
  // With no report, news from before the team's previous game is about that game, not this one
  // (2026-12-01, Drew: UCLA's QB was "out" for USC in pre-game reports, played, and still counted as out for Indiana).
  // Season-long statuses stated earlier still count through the clause below.
  // v4.4: articles posted while that game was being played are about it too (Oklahoma State's QB, "questionable"
  // in two stories an hour after kickoff, played, and counted against the next game): the window opens game_hours later.
  const prevEnd = prev ? Date.parse(prev) + (src.game_hours ?? 0) * 3_600_000 : null;
  const after = reportAt ?? (prevEnd !== null && prevEnd > Date.parse(since) ? new Date(prevEnd).toISOString() : since);
  let rows = db
    .prepare(
      `SELECT ${cols} FROM news_facts WHERE ${base} AND model <> ?
          AND (as_of > ? OR (? IS NULL AND scope = 'season' AND as_of >= ?))
          AND COALESCE(confidence, 0) >= ?
        ORDER BY as_of DESC`,
    )
    .all(team, atIso, src.official_model, after, reportAt, seasonStart, cfg.min_confidence) as FactRow[];
  if (cfg.name_match === 'strict') fullNames(rows, official);
  if (r2 && rows.some((r) => r.as_of <= after)) rows = dropClearedSeasonFacts(db, cfg, src, team, atIso, seasonStart, after, rows, match, outlet);
  for (const g of groupByPlayer(rows, match)) {
    const perSource = new Map<string, FactRow>();
    for (const r of g) {
      const k = outlet(r);
      const have = perSource.get(k);
      // Rows are newest first: keep each outlet's latest word (rules 2: at the same instant, its more severe one).
      if (!have || (r2 && have.as_of === r.as_of && w(r.status) > w(have.status))) perSource.set(k, r);
    }
    const voices = [...perSource.values()].sort((a, b) => w(b.status) - w(a.status));
    if (voices.length < src.min_unofficial_sources) continue;
    // v4.1: the strongest status `min_unofficial_sources` outlets support. Rules 2: the strongest one more than
    // half of them support (25 outlets on UCLA's QB, 4 saying out, was "out"), and never fewer than that minimum.
    const pick = voices[r2 ? Math.max(src.min_unofficial_sources - 1, Math.floor(voices.length / 2)) : src.min_unofficial_sources - 1];
    const position = g.find((r) => r.position && r.position !== 'unknown')?.position ?? pick.position;
    const prior = [...out.values()].find((x) => match(x.player, pick.player));
    // Rules 2: the conference fines schools for a wrong report. News after it can add to an official Out, not lower it.
    if (r2 && prior && prior.status === 'out' && w(pick.status) < prior.weight) continue;
    if (prior) out.delete(prior.player);
    out.set(pick.player, {
      player: prior?.player ?? pick.player,
      position: prior?.position && prior.position !== 'unknown' ? prior.position : position,
      status: pick.status,
      weight: w(pick.status),
      as_of: g[0].as_of,
      source: `${voices.length} outlets`,
      detail: pick.detail,
    });
  }
  return [...out.values()];
}

/**
 * Rules 2: a season-long status stated before the window (`as_of <= after`) is
 * dropped when something later says the player is not out for the season:
 *   - the team's latest official report after it does not list him Out (the
 *     conference reports list season-long absences every week), or
 *   - at least `min_unofficial_sources` outlets have since called him available
 *     or returning (recaps count here: "had two sacks" means he played).
 * Texas, 2026-12-01: Richard Wesley was "out for the season" on two shows in
 * mid-November, played on the 28th, and was still Out at full weight.
 */
function dropClearedSeasonFacts(
  db: Db,
  cfg: ModelV4Config,
  src: NonNullable<ModelV4Config['sources']>,
  team: string,
  atIso: string,
  seasonStart: string,
  after: string,
  rows: FactRow[],
  match: NameMatch,
  outlet: (r: FactRow) => string,
): FactRow[] {
  const w = (s: string) => cfg.status_weights[s] ?? 0;
  const strict = cfg.name_match === 'strict';
  const lastReport = (db.prepare(`SELECT MAX(as_of) AS at FROM news_facts WHERE team = ? AND model = ? AND as_of <= ? AND as_of >= ?`).get(team, src.official_model, atIso, seasonStart) as { at: string | null }).at;
  const listedOut = lastReport
    ? (db.prepare(`SELECT player FROM news_facts WHERE team = ? AND model = ? AND as_of = ? AND status = 'out' AND player IS NOT NULL`).all(team, src.official_model, lastReport) as { player: string }[]).map((r) => r.player)
    : [];
  const clears = db
    .prepare(
      `SELECT player, position, status, scope, as_of, detail, confidence, source_channel, source_url FROM news_facts
        WHERE team = ? AND player IS NOT NULL AND COALESCE(position, '') <> 'coach' AND model <> ?
          AND as_of <= ? AND as_of >= ? AND COALESCE(confidence, 0) >= ? ORDER BY as_of DESC`,
    )
    .all(team, src.official_model, atIso, seasonStart, cfg.min_confidence) as FactRow[];
  const cleared = clears.filter((r) => r.status !== 'unknown' && w(r.status) === 0);
  if (strict) fullNames(cleared, rows);
  const same = (a: string, b: string) => a === b || match(a, b);
  return rows.filter((r) => {
    if (r.as_of > after) return true; // inside the window: ordinary news
    if (lastReport && lastReport > r.as_of && !listedOut.some((p) => same(p, r.player))) return false;
    const voices = new Set(cleared.filter((c) => c.as_of > r.as_of && same(c.player, r.player)).map(outlet));
    return voices.size < src.min_unofficial_sources;
  });
}

export interface CoachEvent {
  name: string | null;
  role: 'head' | 'coordinator' | 'other';
  detail: string;
  as_of: string;
}

const CHANGE_OUT = /\b(fired|dismiss|let go|part(ed|s)? ways|resign|reliev|step(ped|s)? down|depart|demot|no longer|out as|ousted|terminat)/i;
const CHANGE_IN = /\b(interim|promot|named|hired|take over|takes over|taking over|new (head coach|oc|dc|offensive coordinator|defensive coordinator|play-?caller)|play-?call)/i;

// The head coach is the one changing: "interim head coach", "named head coach", "fired head coach X", "head coach X was fired".
const HEAD_CHANGE = /\b(interim head coach|(named|hired|hires|as|new) (the |its |their )?head coach|(fired|fires|dismissed|let go|parted ways with|relieved|ousted|terminated) (its |their |the )?head coach|head coach \S+( \S+)? (was|has been|is|got) (fired|dismissed|let go|relieved|ousted|terminated))/i;
const COORD = /coordinator|\bOC\b|\bDC\b|play-?call/i;

/**
 * Which coach a change fact is about. A sentence that names the head coach as
 * the one making the move ("Head coach Dan Lanning fired offensive coordinator
 * Drew Mehringer") is a coordinator change, not a head-coach change.
 */
export function coachRole(detail: string): CoachEvent['role'] {
  if (HEAD_CHANGE.test(detail)) return 'head';
  if (COORD.test(detail)) return 'coordinator';
  if (/head coach/i.test(detail)) return 'head';
  return 'other';
}

// --- rules 2: whose job changed, read from the title next to the coach's own name ---

const TITLE = String.raw`((?:associate |assistant )?head coach|interim coach|(?:[\w-]+ )?coordinator|play-?call\w*|\bOC\b|\bDC\b)`;
const AUX = String.raw`(?:(?:was|has been|had been|has|had|is|will be|will|would be|is expected to be|is expected to|is set to be|is set to)\s+)?(?:(?:now|officially|also|being|currently)\s+)?`;
// "X was named interim head coach", "X is expected to step in as ...", "X takes over play-calling". The gap may not pass through "by": that names who did it.
const APPOINTED = new RegExp(String.raw`^[,\s]*(?:who\s+)?${AUX}(?:named|appointed|promoted|elevated|hired|tabbed|installed|introduced|given the reins|step(?:s|ped|ping)? in|takes? over|took over|taking over|serv(?:e|es|ed|ing)|assum(?:e|es|ed|ing)|becom(?:e|es|ing)|became)\b((?:(?!\sby\s)[^.;]){0,48}?)${TITLE}`, 'i');
// "X is now NC State's head coach", "... hired X as its new head coach".
const IS_TITLE = new RegExp(String.raw`^[,\s]*(?:who\s+)?(?:is|was|will be|remains|as)\s+(?:now\s+|currently\s+)?((?:(?:the|its|their|a|an|new|next|interim|permanent|acting|full-time|[\w.&-]+(?:\s[\w.&-]+)?(?:'s|’s|s'|s’))\s+){0,4})${TITLE}`, 'i');
// "X was fired as NC State head coach".
const LEFT_AS = new RegExp(String.raw`^[,\s]*(?:(?:was|has been|is)\s+)?(?:fired|dismissed|ousted|relieved|let go|out|resigned|stepped down|steps down|stepping down)\s+as\s+((?:[\w.&'’-]+\s+){0,4}?)${TITLE}`, 'i');
const APPOSITIVE = /^,\s[^,.;]{3,60},\s/;
const HEAD_NO_NAME = /\b(head coach( of [A-Z][\w.&' -]{2,30}?)? (was|has been|is|got) (fired|dismissed|let go|relieved|ousted|terminated)|(fired|fires|firing|dismissed|dismissing|ousted|parted ways with) (its |their |the |his )?head coach|(named|hired|hires) (the |its |their |a )?(new |next )?head coach)\b/i;
// The head coach doing something to his staff: "fired offensive coordinator Y", "fired four assistants".
const ACTS_ON_STAFF = /^\s*(has\s+)?(fired|fires|dismissed|dismisses|relieved|demoted|hired|hires|promoted|promotes|elevated|let go of|parted ways with)\s+(?!by\b)(\S+\s+){0,3}?(coordinator|coach|assistants?|staff|play-?caller|analyst|OC\b|DC\b)/i;

// A head coach named in a fact is the change only when the wording says so; "Coach X has not named a starter" is not one.
const HEAD_TITLE_CHANGE = /\b((interim|acting|new|next|former|ex-?|then-?|fired|ousted|dismissed)\s+(head\s+)?coach|(fired|fires|firing|dismissed|dismisses|ousted|let go of|parted ways with|relieved|hired|hires|named|introduced)\s+((its|their|the|his)\s+)?(\S+\s+){0,3}(head\s+)?coach)$/i;
const HEAD_VERB_CHANGE = /^[,\s]*(?:,[^,]{0,60},\s*)?(?:(?:was|has been|had been|is|got|and \w[\w ]{0,30}?)\s+)?(fired|dismissed|let go|relieved|ousted|terminated|out\b|no longer|resign\w*|step\w* down|parted|part ways|hired|named|introduced|departed|gone)/i;
const ACTOR_BY = /\b(fired|dismissed|let go|relieved|ousted|demoted|hired|promoted|named|elevated|handed \S+|removed)\s+by\s+(\S+\s+){0,4}coach$/i;

function titleRole(title: string, team: string): CoachEvent['role'] | null {
  const t = title.trim().replace(/[\s,:]+$/, '');
  if (/\b(associate|assistant) head coach$/i.test(t)) return 'other';
  if (/\bhead coach( and [\w -]+)?$/i.test(t)) return 'head'; // "Interim head coach and defensive coordinator X"
  if (/(coordinator|\boc|\bdc|play-?call\w*)$/i.test(t)) return 'coordinator';
  const m = t.match(/(?:^|(\S+)\s+)coach$/i);
  if (!m) return null;
  // A bare "coach X" is how the press writes the head coach, unless a unit or rank comes first ("QB coach", "line coach").
  const lead = (m[1] ?? '').toLowerCase().replace(/[^a-z-]/g, '');
  const headish = ['', 'interim', 'former', 'ex', 'new', 'then', 'longtime', 'embattled', 'fired', 'fires', 'firing', 'dismissed', 'ousted', 'its', 'their', 'the', 'under', 'and', 'with', 'for', 'says', 'hired'];
  return headish.includes(lead) || nameTokens(team).includes(lead) ? 'head' : 'other';
}

/** The longest of `schools` named in `text`, or null. */
function schoolIn(text: string, schools: readonly string[]): string | null {
  const low = ` ${text.toLowerCase().replace(/[’']s\b|s[’']/g, (x) => (x.startsWith('s') ? 's' : ''))} `;
  let best: string | null = null;
  for (const sc of schools) if (low.includes(` ${sc.toLowerCase()} `) && (!best || sc.length > best.length)) best = sc;
  return best;
}

/**
 * Rules 2 (v4.4+): the role of the coach the fact names, for `team`. coachRole
 * called a change a head-coach change whenever "head coach" appeared anywhere
 * ("Safeties coach X was fired by head coach Y", "DC X was hired as
 * Cincinnati's new head coach"). Here the title has to belong to the named
 * coach, in this order:
 *   1. the job he is given or leaves, stated after his name ("X was named
 *      interim head coach", "X was fired as NC State head coach"); a job at
 *      another school (`schools`: every team name on file) is not this team's;
 *   2. the title in front of his name ("Interim head coach Rick Stockstill"),
 *      unless he is the one acting ("Head coach X fired offensive coordinator
 *      Y", "... was fired by head coach X");
 *   3. a title set off by commas after his name.
 * A head coach who is only mentioned ("Coach X has not named a starter") is no
 * change: the wording has to say he left or arrived, or the fact has to be a
 * departure (`leaving`).
 * With no name to anchor on, only the explicit head-coach wordings count.
 */
export function coachRoleStrict(detail: string, name: string | null, team: string, schools: readonly string[] = [], leaving = false): CoachEvent['role'] {
  const tokens = name ? nameTokens(name) : [];
  const last = tokens[tokens.length - 1];
  // His full name when the fact spells it out (a brother or namesake can share the last name), else the last name.
  const low = detail.toLowerCase();
  const full = tokens.length > 1 ? low.match(new RegExp(`\\b${tokens[0]}\\b[^a-z]{1,3}(?:[a-z.'’-]+ ){0,2}?${last}\\b`)) : null;
  const at = !last ? -1 : full ? full.index! + full[0].length - last.length : low.search(new RegExp(`\\b${last}\\b`));
  if (!last || at < 0) {
    if (HEAD_CHANGE.test(detail) || HEAD_NO_NAME.test(detail)) return 'head';
    return COORD.test(detail) ? 'coordinator' : 'other';
  }
  const after = detail.slice(at + last.length).replace(/^(\s+(jr|sr|ii|iii|iv)\b\.?)?/i, '');
  const elsewhere = (gap: string) => {
    const sc = schoolIn(gap, schools);
    return sc !== null && sc !== team;
  };
  const given = (text: string): CoachEvent['role'] | null => {
    for (const re of [APPOINTED, IS_TITLE, LEFT_AS]) {
      const m = text.match(re);
      if (!m) continue;
      if (elsewhere(m[1])) return 'other';
      const role = titleRole(/play-?call/i.test(m[2]) ? 'play-caller' : m[2], team);
      if (role) return role;
    }
    return null;
  };
  const appositive = after.match(APPOSITIVE);
  const job = given(after) ?? (appositive ? given(after.slice(appositive[0].length - 1)) : null);
  if (job) return job;

  // The title in front of the name: skip the first name(s) that lead into the last name.
  let before = detail.slice(0, at).replace(/[\s.'’-]+$/, '');
  let lead = titleRole(before.slice(-48), team);
  for (let i = 0; i < 3 && lead === null; i++) {
    const cut = before.replace(/\s*[A-Z][\w.'’-]*$/, '');
    if (cut === before) break;
    before = cut;
    lead = titleRole(before.slice(-48), team);
  }
  if (lead === 'head') {
    if (ACTOR_BY.test(before.slice(-70))) return COORD.test(before) ? 'coordinator' : 'other'; // "... was fired by head coach X"
    if (ACTS_ON_STAFF.test(after)) return COORD.test(after) ? 'coordinator' : 'other';
    // `leaving`: the fact itself is a departure (status out and a firing or resigning verb), and he is its subject.
    const arriving = /\b(new|next|interim)\b[^.;]{0,30}\bhead coach\b/i.test(after) || /^(\S+\s+){0,3}(appointed|taking over|takes over|took over)\b/i.test(after);
    return leaving || arriving || HEAD_TITLE_CHANGE.test(before.slice(-70)) || HEAD_VERB_CHANGE.test(after) ? 'head' : 'other';
  }
  if (lead) return lead;
  if (appositive) {
    const t = appositive[0].match(new RegExp(TITLE, 'i'));
    const role = t && !elsewhere(appositive[0]) ? titleRole(t[1], team) : null;
    if (role) return role;
  }
  return COORD.test(detail) && !/head coach/i.test(detail) ? 'coordinator' : 'other';
}

const schoolCache = new WeakMap<Db, string[]>();
/** Every team name in the schedule, for telling "hired as Cincinnati's head coach" from this team's own job. */
function knownSchools(db: Db): string[] {
  let v = schoolCache.get(db);
  if (!v) {
    v = (db.prepare(`SELECT home_team AS t FROM games UNION SELECT away_team FROM games`).all() as { t: string }[]).map((r) => r.t);
    schoolCache.set(db, v);
  }
  return v;
}

const isCoachChange = (status: string, detail: string) => (status === 'out' && CHANGE_OUT.test(detail)) || CHANGE_IN.test(detail);
const ROLE_COST: Record<CoachEvent['role'], number> = { other: 0, coordinator: 1, head: 2 };

/**
 * Coaching changes for a team within coach.window_days before `atIso`.
 * v4 to v4.3: a change is dated by the newest fact that mentions it, so one
 * firing stayed "recent" for as long as shows kept bringing it up (Florida
 * State's Nov 1 firing had 121 head-coach facts through Dec 7).
 * Rules 2 (v4.4+): a change is dated by the first fact this season that
 * reports it. Mentions are grouped per coach and direction (leaving or
 * arriving); the coach's role is the one most of his mentions give him
 * (coachRoleStrict; a tie goes to the cheaper role); then entries of one role
 * and direction whose mentions run into each other are one story. A change
 * that happened before coaching facts were collected is dated by the first
 * time it came up, which is the best the data can do.
 */
export function coachChanges(db: Db, cfg: ModelV4Config, team: string, atIso: string): CoachEvent[] {
  const since = new Date(Date.parse(atIso) - cfg.coach.window_days * 86_400_000).toISOString();
  if (rev2(cfg)) {
    const all = db
      .prepare(`SELECT player, status, detail, as_of FROM news_facts WHERE team = ? AND position = 'coach' AND as_of <= ? AND as_of >= ? AND COALESCE(confidence, 0) >= ? ORDER BY as_of ASC`)
      .all(team, atIso, seasonStartIso(atIso, true), cfg.min_confidence) as { player: string | null; status: string; detail: string | null; as_of: string }[];
    const schools = knownSchools(db);
    const chain = cfg.coach.window_days * 86_400_000;
    type Ev = { name: string | null; leaving: boolean; first: string; last: string; detail: string; roles: CoachEvent['role'][] };
    const roleOf = (e: Ev): CoachEvent['role'] =>
      (['other', 'coordinator', 'head'] as const).reduce((best, r) => (e.roles.filter((x) => x === r).length > e.roles.filter((x) => x === best).length ? r : best), 'other' as CoachEvent['role']);
    // 1. One entry per coach and direction (leaving or arriving); a fact naming nobody stands alone for now.
    const byCoach: Ev[] = [];
    for (const r of all) {
      const d = r.detail ?? '';
      if (!isCoachChange(r.status, d)) continue;
      const leaving = r.status === 'out' && CHANGE_OUT.test(d);
      const role = coachRoleStrict(d, r.player, team, schools, leaving);
      const name = r.player;
      const e = name ? byCoach.find((x) => x.leaving === leaving && x.name && sameName(x.name, name)) : undefined;
      if (e) {
        e.last = r.as_of;
        e.roles.push(role);
      } else byCoach.push({ name, leaving, first: r.as_of, last: r.as_of, detail: d, roles: [role] });
    }
    // 2. One story per role and direction: entries whose mentions run into each other (each starting within the
    // window of the last mention so far) are the same change told again: a misspelled name, no name, the next
    // interim, the permanent hire for a vacancy already counted. The story is dated by its first mention.
    const stories: (Ev & { role: CoachEvent['role'] })[] = [];
    for (const e of byCoach.map((x) => ({ ...x, role: roleOf(x) })).sort((x, y) => (x.first < y.first ? -1 : x.first > y.first ? 1 : 0))) {
      const cur = [...stories].reverse().find((x) => x.leaving === e.leaving && x.role === e.role);
      if (cur && Date.parse(e.first) - Date.parse(cur.last) <= chain) {
        if (e.last > cur.last) cur.last = e.last;
        if (!cur.name) cur.name = e.name;
      } else stories.push(e);
    }
    return stories
      .filter((e) => e.first >= since)
      .sort((x, y) => ROLE_COST[y.role] - ROLE_COST[x.role] || (x.first < y.first ? 1 : -1))
      .map((e) => ({ name: e.name, role: e.role, detail: e.detail, as_of: e.first }));
  }
  const rows = db
    .prepare(`SELECT player, status, detail, as_of FROM news_facts WHERE team = ? AND position = 'coach' AND as_of <= ? AND as_of >= ? AND COALESCE(confidence, 0) >= ? ORDER BY as_of DESC`)
    .all(team, atIso, since, cfg.min_confidence) as { player: string | null; status: string; detail: string | null; as_of: string }[];
  const out: CoachEvent[] = [];
  for (const r of rows) {
    const d = r.detail ?? '';
    const isChange = (r.status === 'out' && CHANGE_OUT.test(d)) || CHANGE_IN.test(d);
    if (!isChange) continue;
    if (out.some((e) => e.name && r.player && sameName(e.name, r.player))) continue;
    out.push({ name: r.player, role: coachRole(d), detail: d, as_of: r.as_of });
  }
  return out;
}

// ------------------------------------------------------------ adjustment

export interface LostItem {
  player: string;
  group: Group;
  status: string;
  points: number;
  note: string;
}

export interface TeamAdjustment {
  team: string;
  points: number; // points of spread lost
  items: LostItem[];
  coach: CoachEvent[];
  coachPoints: number;
}

export function teamAdjustment(
  cfg: ModelV4Config,
  team: string,
  statuses: PlayerStatus[],
  importance: ImportanceIndex,
  starter: Starter | undefined,
  missed: number,
  coach: CoachEvent[],
): TeamAdjustment {
  const match = nameMatcher(cfg);
  const items: LostItem[] = [];
  let qb = 0;
  let ol = 0;
  let other = 0;
  for (const s of statuses) {
    if (s.weight <= 0) continue;
    const imp = lookupImportance(importance, team, s.player, match, s.position);
    const group = positionGroup(imp?.position ?? s.position);
    let pts = 0;
    let note = '';
    if (group === 'QB') {
      // sameName in every version: only a QB reaches this line, and the stats feed's first name can differ from the roster's.
      if (!starter || !(starter.player === s.player || sameName(s.player, starter.player))) continue; // backups don't count
      const fade = Math.max(cfg.qb.min_fade, 1 - cfg.qb.fade_per_missed_week * missed);
      pts = cfg.qb.points * s.weight * fade;
      note = missed > 0 ? `starter; missed ${missed} straight week(s), so ${Math.round(fade * 100)}% of the penalty` : 'starter';
      qb += pts;
    } else if (group === 'RB') {
      pts = cfg.rb_points * (imp?.rush ?? 0) * s.weight;
      note = `${Math.round((imp?.rush ?? 0) * 100)}% of team rushing yards`;
    } else if (group === 'REC') {
      pts = cfg.receiver_points * (imp?.rec ?? 0) * s.weight;
      note = `${Math.round((imp?.rec ?? 0) * 100)}% of team receiving yards`;
    } else if (group === 'DEF') {
      pts = cfg.defense_points * (imp?.def ?? 0) * s.weight;
      note = `${Math.round((imp?.def ?? 0) * 100)}% of team defensive impact`;
    } else if (group === 'OL') {
      pts = cfg.ol_points_each * s.weight;
      note = 'offensive line (flat value)';
      ol += pts;
    } else continue;
    if (group !== 'QB' && group !== 'OL') other += pts;
    if (pts > 0.005) items.push({ player: s.player, group, status: s.status, points: pts, note });
  }
  const nonQb = Math.min(cfg.non_qb_cap, other + Math.min(cfg.ol_cap, ol));
  const head = coach.some((c) => c.role === 'head');
  const coord = coach.some((c) => c.role === 'coordinator');
  const coachPoints = (head ? cfg.coach.head_coach_change_points : 0) + (coord ? cfg.coach.coordinator_change_points : 0);
  items.sort((a, b) => b.points - a.points);
  return { team, points: qb + nonQb + coachPoints, items, coach, coachPoints };
}

/** v4 probability for the yes team from its v1 probability and both teams' adjustments. */
export function predictV4(cfg: ModelV4Config, p1: number, yes: TeamAdjustment, opp: TeamAdjustment): number {
  const z = logit(p1) + cfg.points_to_logit * (opp.points - yes.points);
  const [lo, hi] = cfg.clamp;
  return clamp(sigmoid(z), lo, hi);
}
