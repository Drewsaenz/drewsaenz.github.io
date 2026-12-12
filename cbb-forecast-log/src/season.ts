/**
 * Season dates. CBBD numbers a season by the year it ends (2025-26 = 2026); `checkSeason` fails loud on the
 * first backfill if the feed says otherwise, rather than storing a season under the wrong number.
 */

/** Date range a season's games fall in (UTC dates, inclusive): Nov 1 to Apr 30. Early-season events start in November. */
export function seasonRange(season: number): { from: string; to: string } {
  return { from: `${season - 1}-11-01`, to: `${season}-04-30` };
}

/** The season in progress (or the next one, in the summer) on a date. */
export function seasonFor(date: Date): number {
  return date.getUTCMonth() >= 6 ? date.getUTCFullYear() + 1 : date.getUTCFullYear();
}

export const day = (iso: string, add = 0): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
};

export const today = (now = new Date()): string => now.toISOString().slice(0, 10);

/** Inclusive date windows of `size` days covering from..to. */
export function windows(from: string, to: string, size: number): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (let a = from; a <= to; a = day(a, size)) {
    const b = day(a, size - 1);
    out.push({ from: a, to: b < to ? b : to });
  }
  return out;
}

/**
 * CBBD date filters take a start and end timestamp, both inclusive (checked on the 2027 backfill: a 3-day window
 * ending at the next midnight also returned that midnight's games, and 00:00 UTC is a 7 pm ET tip, so about one game
 * in ten came back in two windows). The window ends at 23:59:59 of its last day.
 */
export const rangeQuery = (w: { from: string; to: string }) => ({ startDateRange: `${w.from}T00:00:00Z`, endDateRange: `${w.to}T23:59:59Z` });

export function checkSeason(expected: number, seen: number[]): void {
  const bad = [...new Set(seen.filter((s) => s !== expected))];
  if (bad.length) throw new Error(`asked for season ${expected} by date (${seasonRange(expected).from}..${seasonRange(expected).to}) but the feed labelled games ${bad.join(', ')}. The season numbering assumption in src/season.ts is wrong; fix it before backfilling.`);
}
