/**
 * Network side of v4: fetch the season stats it weighs players by (cached CFBD
 * calls), then build each team's adjustment from the DB as of a timestamp.
 * Kept apart from src/model/v4.ts so the model math stays pure and testable.
 */
import type { Db } from '../db';
import type { CfbdClient } from '../sources/cfbd';
import type { Starter } from './v2';
import { applyDepthChart, depthChart } from './v43';
import { buildImportance, coachChanges, latestStatuses, nameMatcher, teamAdjustment, weeksMissed, type ImportanceIndex, type ModelV4Config, type StatRow, type TeamAdjustment } from './v4';

export interface V4Inputs {
  importance: ImportanceIndex;
  /** Passing rows per completed week, newest first (for QB weeks missed). */
  weekly: StatRow[][];
}

export async function loadV4Inputs(cfbd: CfbdClient, cfg: ModelV4Config, season: number, week: number): Promise<V4Inputs> {
  const [rush, rec, def] = [await cfbd.playerStats(season, 'rushing'), await cfbd.playerStats(season, 'receiving'), await cfbd.playerStats(season, 'defensive')];
  const weekly: StatRow[][] = [];
  // Bowl weeks are this project's own numbers, and a bowl team's last game can be a month back. So in the
  // postseason the newest "week" is everything thrown in bowls and playoff games so far (for a team that has
  // already played one, that is its previous game or games), followed by the regular season's last weeks.
  // Live snapshots only see games already played; a later replay of an early bowl week sees the whole postseason.
  const lastReg = await cfbd.lastRegularWeek(season);
  if (week > lastReg) weekly.push(await cfbd.playerStats(season, 'passing', undefined, true));
  const from = Math.min(week - 1, lastReg);
  for (let w = from; w >= 1 && w > from - cfg.qb.weeks_checked; w--) weekly.push(await cfbd.playerStats(season, 'passing', { start: w, end: w }));
  return { importance: buildImportance(rush, rec, def), weekly };
}

/** One team's v4 adjustment as of `atIso`, memoized per run by the caller. */
export function adjustmentFor(db: Db, cfg: ModelV4Config, inputs: V4Inputs, starters: Map<string, Starter>, team: string, atIso: string): TeamAdjustment {
  const starter = starters.get(team);
  const missed = starter ? weeksMissed(inputs.weekly, team, starter.player, nameMatcher(cfg)) : 0;
  const adj = teamAdjustment(cfg, team, latestStatuses(db, cfg, team, atIso), inputs.importance, starter, missed, coachChanges(db, cfg, team, atIso));
  return cfg.depth_chart ? applyDepthChart(cfg, adj, depthChart(db, cfg, team, starter, atIso)) : adj;
}

/** "Texas -3.4 (Smothers RB out 1.4, Simmons EDGE questionable 0.4, ...)" for logs. */
export function describe(a: TeamAdjustment, max = 4): string {
  if (a.points < 0.05 && a.coach.length === 0) return `${a.team} 0`;
  const parts = a.items.slice(0, max).map((i) => `${i.player.split(' ').slice(-1)[0]} ${i.group} ${i.status} ${i.points.toFixed(1)}`);
  if (a.items.length > max) parts.push(`+${a.items.length - max} more`);
  for (const c of a.coach) parts.push(`${c.role === 'head' ? 'HC' : c.role === 'coordinator' ? 'coord' : 'staff'} change${c.name ? ` (${c.name})` : ''}`);
  return `${a.team} -${a.points.toFixed(1)} (${parts.join(', ')})`;
}
