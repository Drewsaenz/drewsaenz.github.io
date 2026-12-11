import type { GameRow } from './types';

/**
 * Season year for a date. The regular season runs late Aug -> early Dec, so any
 * date from June onward belongs to that calendar year's season and Jan-May to
 * the previous one (so January's bowls and playoff games stay with their season).
 */
export function seasonFor(now: Date): number {
  const y = now.getUTCFullYear();
  return now.getUTCMonth() >= 5 ? y : y - 1;
}

/** Games with at least one FBS team. The CFBD feed carries every division; only FBS games have ratings and markets. */
export function fbsGames(games: GameRow[]): GameRow[] {
  const fbs = games.filter((g) => g.fbs !== false);
  return fbs.length > 0 ? fbs : games;
}

const WEEK_MS = 7 * 86_400_000;

/** The first Tuesday 10:00 UTC (4 or 5 AM Central) after `iso`: where one snapshot week ends and the next begins. */
export function nextTuesdayEdge(iso: string): number {
  const d = new Date(iso);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 10) + ((2 - d.getUTCDay() + 7) % 7) * 86_400_000;
  if (t <= d.getTime()) t += WEEK_MS;
  return t;
}

/** The last week of the regular season: the highest week number among regular-season games with an FBS team. */
export function lastRegularWeek(games: GameRow[]): number | null {
  const pool = fbsGames(games.filter((g) => !g.postseason));
  return pool.length > 0 ? Math.max(...pool.map((g) => g.week)) : null;
}

/**
 * CFBD files every bowl and playoff game under "postseason week 1", which would collide with
 * the real week 1 (ratings, lines and the week pointer are all keyed by week). So postseason
 * games get this project's own numbers: weeks run Tuesday to Tuesday (the snapshot rhythm),
 * counted on from the regular season's last FBS game. With Army-Navy in week 15 on Dec 12,
 * week 16 is Dec 15 to Dec 22, week 17 the seven days after, and so on. A postseason game
 * played before that first Tuesday shares the last regular week.
 */
export function withPostseasonWeeks(regular: GameRow[], post: GameRow[]): GameRow[] {
  const pool = fbsGames(regular);
  const last = lastRegularWeek(regular);
  if (post.length === 0 || last === null) return post.map((g) => ({ ...g, postseason: true }));
  const edge = nextTuesdayEdge(pool.map((g) => g.kickoff_utc).sort().pop()!);
  return post.map((g) => ({ ...g, postseason: true, week: Math.max(last, last + 1 + Math.floor((Date.parse(g.kickoff_utc) - edge) / WEEK_MS)) }));
}

/**
 * "Current week" = the week of the next FBS game to kick off at or after `now`.
 * After the last game, returns the final week (jobs will then find nothing
 * upcoming and write nothing). Returns null when the schedule is empty.
 *
 * Lower-division games are ignored: their week numbers and late kickoffs used
 * to move the pointer before the FBS week was over. A game replayed long after
 * its original week keeps its old week number, so an upcoming game more than
 * one week behind the games already played is ignored too.
 */
export function currentWeek(games: GameRow[], now: Date): number | null {
  if (games.length === 0) return null;
  const pool = fbsGames(games);
  const t = now.getTime();
  const started = pool.filter((g) => Date.parse(g.kickoff_utc) < t);
  const floor = started.length > 0 ? Math.max(...started.map((g) => g.week)) - 1 : -Infinity;
  const upcoming = pool.filter((g) => Date.parse(g.kickoff_utc) >= t && g.week >= floor);
  if (upcoming.length === 0) return Math.max(...pool.map((g) => g.week));
  const next = Math.min(...upcoming.map((g) => Date.parse(g.kickoff_utc)));
  return Math.min(...upcoming.filter((g) => Date.parse(g.kickoff_utc) === next).map((g) => g.week));
}

/** ISO-8601 week label used for report file names: YYYY-WW. */
export function isoWeekLabel(d: Date): string {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = date.getUTCDay() || 7; // Mon=1..Sun=7
  date.setUTCDate(date.getUTCDate() + 4 - day); // Thursday of this week
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-${String(week).padStart(2, '0')}`;
}
