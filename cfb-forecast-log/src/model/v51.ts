/**
 * Model v5.1 ("v5.1-fused"): v5's formula and fitted weights, with an injury
 * term that counts only news the line is unlikely to have priced yet.
 *
 * Week 11 showed v5 moving away from Vegas on old news: a starting QB out for
 * three weeks, a two-week-old benching stored as "limited", a coordinator fired
 * two weeks earlier. The line knew all of it. v5.1 keeps v4.1's adjustment
 * (official report first, two outlets otherwise) and then drops:
 *   - a starting QB who already missed the team's previous game (CFBD weekly
 *     passing: no attempts while the team threw);
 *   - any other player who was already listed out or doubtful for the previous
 *     game (a fact before its kickoff within prev_window_days, or a season-long
 *     status stated before it);
 *   - coaching changes reported before the previous game kicked off.
 * Caps (OL, non-QB) are re-applied to what is left. With no previous game on
 * file, nothing is dropped.
 *
 * Same fitted coefficients as v5 (config/model-v5.1.json copies them): the
 * injury weight c was held at its prior in that fit, so nothing was learned
 * from the old-news term that this version removes.
 */
import type { Db } from '../db';
import { resolveLoneSurnames, sameName, sameNameStrict, type NameMatch } from './v2';
import { nameMatcher, rev2, seasonStartIso, siteOf, type LostItem, type ModelV4Config, type TeamAdjustment } from './v4';

export interface FreshOptions {
  /** How far before the previous kickoff an "out/doubtful" fact still describes that game. */
  prev_window_days: number;
}

export const DEFAULT_FRESH: FreshOptions = { prev_window_days: 10 };

/** Kickoff of the team's most recent game before `atIso`, or null. */
export function previousKickoff(db: Db, team: string, atIso: string): string | null {
  return (db.prepare(`SELECT MAX(kickoff_utc) AS k FROM games WHERE (home_team = ? OR away_team = ?) AND kickoff_utc < ?`).get(team, team, atIso) as { k: string | null }).k;
}

/** Was this player already listed out or doubtful for the game that kicked off at `prevKick`? */
export function alreadyOut(db: Db, team: string, player: string, prevKick: string, opts: FreshOptions = DEFAULT_FRESH, match: NameMatch = sameName): boolean {
  const from = new Date(Date.parse(prevKick) - opts.prev_window_days * 86_400_000).toISOString();
  const season = `${prevKick.slice(0, 4)}-07-01T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT player FROM news_facts
        WHERE team = ? AND player IS NOT NULL AND status IN ('out', 'doubtful') AND COALESCE(game_ref, '') <> 'previous'
          AND COALESCE(confidence, 0) >= 0.5 AND as_of <= ?
          AND (as_of >= ? OR (scope = 'season' AND as_of >= ?))`,
    )
    .all(team, prevKick, from, season) as { player: string }[];
  // Strict matching (v5.2): a bare last name counts for the one full name on file that carries it.
  const full = match === sameNameStrict ? resolveLoneSurnames([...rows.map((r) => r.player), player]) : new Map<string, string>();
  const who = full.get(player) ?? player;
  return rows.some((r) => r.player === player || match(full.get(r.player) ?? r.player, who));
}

/**
 * Rules 2 (v4.4+, the layer under v6): was he listed out or doubtful going into
 * the game that kicked off at `prevKick`? alreadyOut says yes on any single
 * fact in the window, even one the same outlet took back the next day or the
 * official report overruled. Here:
 *   - an official report posted for that game is the whole truth up to its
 *     posting time (a player it does not list was available), as in the layer;
 *   - otherwise, and for news after the report, each outlet's latest word
 *     before kickoff counts once, and one outlet still saying out or doubtful
 *     is enough. One is deliberate: dropping an item only moves the model back
 *     toward the line, so the filter leans toward dropping.
 */
export function alreadyOutLatest(db: Db, cfg: ModelV4Config, team: string, player: string, prevKick: string, opts: FreshOptions = DEFAULT_FRESH): boolean {
  const match = nameMatcher(cfg);
  const officialModel = cfg.sources?.official_model ?? 'availability-report';
  const from = new Date(Date.parse(prevKick) - opts.prev_window_days * 86_400_000).toISOString();
  const before = previousKickoff(db, team, prevKick);
  // News posted while that game was being played still describes it (sources.game_hours).
  const until = new Date(Date.parse(prevKick) + (cfg.sources?.game_hours ?? 0) * 3_600_000).toISOString();
  const reportAt = (db.prepare(`SELECT MAX(as_of) AS at FROM news_facts WHERE team = ? AND model = ? AND as_of <= ? AND as_of > ?`).get(team, officialModel, prevKick, before && before > from ? before : from) as { at: string | null }).at;
  const all = db
    .prepare(
      `SELECT player, status, as_of, model, source_channel, source_url FROM news_facts
        WHERE team = ? AND player IS NOT NULL AND status <> 'unknown' AND COALESCE(game_ref, '') <> 'previous'
          AND COALESCE(confidence, 0) >= ? AND as_of <= ?
          AND (as_of >= ? OR (scope = 'season' AND as_of >= ?))
        ORDER BY as_of DESC`,
    )
    .all(team, cfg.min_confidence, until, from, seasonStartIso(prevKick, true)) as { player: string; status: string; as_of: string; model: string; source_channel: string | null; source_url: string | null }[];
  const full = match === sameNameStrict ? resolveLoneSurnames([...all.map((r) => r.player), player]) : new Map<string, string>();
  const who = full.get(player) ?? player;
  const mine = all.filter((r) => r.player === player || match(full.get(r.player) ?? r.player, who));
  const counted = reportAt ? mine.filter((r) => (r.model === officialModel ? r.as_of === reportAt : r.as_of > reportAt)) : mine.filter((r) => r.model !== officialModel);
  const w = (st: string) => cfg.status_weights[st] ?? 0;
  const latest = new Map<string, { status: string; as_of: string }>();
  for (const r of counted) {
    const k = r.model === officialModel ? 'official' : (r.source_channel ?? siteOf(r.source_url));
    const have = latest.get(k);
    if (!have || (have.as_of === r.as_of && w(r.status) > w(have.status))) latest.set(k, r); // newest first; same instant: the more severe
  }
  return [...latest.values()].some((v) => v.status === 'out' || v.status === 'doubtful');
}

/**
 * v4.1 adjustment -> only what is new since the team's previous game.
 * `qbMissed` = straight weeks the starting QB has already missed (weeksMissed).
 */
export function freshAdjustment(db: Db, cfg: ModelV4Config, adj: TeamAdjustment, atIso: string, qbMissed: number, opts: FreshOptions = DEFAULT_FRESH): TeamAdjustment & { dropped: LostItem[] } {
  const prevKick = previousKickoff(db, adj.team, atIso);
  if (!prevKick) return { ...adj, dropped: [] };
  const kept: LostItem[] = [];
  const dropped: LostItem[] = [];
  for (const i of adj.items) {
    const stale = i.group === 'QB' ? qbMissed > 0 : rev2(cfg) ? alreadyOutLatest(db, cfg, adj.team, i.player, prevKick, opts) : alreadyOut(db, adj.team, i.player, prevKick, opts, nameMatcher(cfg));
    (stale ? dropped : kept).push(i);
  }
  const coach = adj.coach.filter((c) => Date.parse(c.as_of) > Date.parse(prevKick));
  const qb = kept.filter((i) => i.group === 'QB').reduce((n, i) => n + i.points, 0);
  const ol = kept.filter((i) => i.group === 'OL').reduce((n, i) => n + i.points, 0);
  const other = kept.filter((i) => i.group !== 'QB' && i.group !== 'OL').reduce((n, i) => n + i.points, 0);
  const nonQb = Math.min(cfg.non_qb_cap, other + Math.min(cfg.ol_cap, ol));
  const head = coach.some((c) => c.role === 'head');
  const coord = coach.some((c) => c.role === 'coordinator');
  const coachPoints = (head ? cfg.coach.head_coach_change_points : 0) + (coord ? cfg.coach.coordinator_change_points : 0);
  return { team: adj.team, points: qb + nonQb + coachPoints, items: kept, coach, coachPoints, dropped };
}
