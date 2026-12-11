/**
 * When the scheduled jobs run (America/Chicago) and the two guards the snapshot job builds on those times:
 * a scheduled kind is written only inside its window (hard rule 2), and its ratings must come from this
 * week's scheduled pull. Pure functions. cron.example and src/scheduler.ts carry the same times.
 */
export const SCHEDULE_TZ = 'America/Chicago';

const MIN = 60_000;
const DAY_MIN = 1440;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const parts = new Intl.DateTimeFormat('en-US', { timeZone: SCHEDULE_TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const stamp = new Intl.DateTimeFormat('en-US', { timeZone: SCHEDULE_TZ, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Day of week (0 = Sunday) and minutes since midnight on the Chicago wall clock. */
export function chicago(d: Date): { dow: number; minutes: number } {
  const p: Record<string, string> = {};
  for (const x of parts.formatToParts(d)) p[x.type] = x.value;
  return { dow: DOW.indexOf(p.weekday), minutes: Number(p.hour) * 60 + Number(p.minute) + Number(p.second) / 60 };
}

/** "Tue, Dec 8, 07:00 CT", for log lines. */
export function localStamp(d: Date): string {
  return `${stamp.format(d)} CT`;
}

export type ScheduledKind = 'tuesday' | 'report' | 'friday';

/**
 * The window each scheduled kind may be written in. Cron fires at the start (Tue 07:00; Wed 19:40, 20:40, 21:40;
 * Fri 19:40); the rest is room for one rerun after a failure. Tuesday's reaches past the 12:00 ratings re-pull.
 */
export const SNAPSHOT_WINDOWS: Record<ScheduledKind, { dow: number; from: number; to: number; label: string }> = {
  tuesday: { dow: 2, from: 7 * 60, to: 13 * 60, label: 'Tuesday 07:00 to 13:00' },
  report: { dow: 3, from: 19 * 60 + 30, to: 23 * 60, label: 'Wednesday 19:30 to 23:00' },
  friday: { dow: 5, from: 19 * 60 + 30, to: 23 * 60, label: 'Friday 19:30 to 23:00' },
};

export function isScheduledKind(kind: string): kind is ScheduledKind {
  return kind in SNAPSHOT_WINDOWS;
}

export function inWindow(kind: ScheduledKind, now: Date): boolean {
  const w = SNAPSHOT_WINDOWS[kind];
  const t = chicago(now);
  return t.dow === w.dow && t.minutes >= w.from && t.minutes < w.to;
}

/** Minutes from the latest (dow, minutes) wall-clock time back to `l`, in [0, 7 days). */
function minutesSince(l: { dow: number; minutes: number }, dow: number, minutes: number): number {
  const m = ((l.dow - dow + 7) % 7) * DAY_MIN + (l.minutes - minutes);
  return m < 0 ? m + 7 * DAY_MIN : m;
}

/** The latest instant at or before `now` when the Chicago wall clock read `dow` at `minutes` past midnight. */
export function lastLocal(dow: number, minutes: number, now: Date): Date {
  const t = now.getTime() - minutesSince(chicago(now), dow, minutes) * MIN;
  // A clock change between the two instants leaves `t` an hour off the wall-clock target: correct once.
  let off = minutesSince(chicago(new Date(t)), dow, minutes);
  if (off > 3.5 * DAY_MIN) off -= 7 * DAY_MIN;
  return new Date(Math.floor((t - off * MIN) / 1000) * 1000);
}

/** The ratings job's scheduled pulls. The first is the week's pull; the other two catch sources that post late. */
export const RATINGS_PULLS = [
  { dow: 2, minutes: 6 * 60 },
  { dow: 2, minutes: 12 * 60 },
  { dow: 3, minutes: 6 * 60 },
];
/** A pull counts as due this long after its scheduled time, so a snapshot that starts beside it does not call it missed. */
export const RATINGS_GRACE_MIN = 30;

export type RatingsAge =
  | { status: 'fresh' }
  /** Pulled before this week's Tuesday 06:00 pull: last week's numbers (audit item 11, week 13). */
  | { status: 'before_week_pull'; due: Date }
  /** This week's pull landed, a later re-pull did not. */
  | { status: 'missed_repull'; due: Date };

/** How a ratings set fetched at `fetchedAt` stands against the scheduled pulls due by `now`. */
export function ratingsAge(fetchedAt: string, now: Date): RatingsAge {
  const at = new Date(now.getTime() - RATINGS_GRACE_MIN * MIN);
  const fetched = Date.parse(fetchedAt);
  const weekPull = lastLocal(RATINGS_PULLS[0].dow, RATINGS_PULLS[0].minutes, at);
  if (fetched < weekPull.getTime()) return { status: 'before_week_pull', due: weekPull };
  const latest = new Date(Math.max(...RATINGS_PULLS.map((p) => lastLocal(p.dow, p.minutes, at).getTime())));
  if (fetched < latest.getTime()) return { status: 'missed_repull', due: latest };
  return { status: 'fresh' };
}
