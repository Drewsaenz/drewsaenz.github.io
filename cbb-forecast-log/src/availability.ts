/**
 * Official availability reports -> news_facts (ported from cfb-forecast-log's src/availability.ts).
 *
 * TranscriptGPT's availability.js saves each basketball report as slim JSON under data/availability/<source>/
 * (sec-mbb: SEC conference games; ncaa-mbb: the NCAA D-I report). One team's rows from one report become facts at
 * confidence 1 with model 'availability-report', which the availability layer (src/model/avail.ts) reads as the
 * whole truth for that team up to the report's posting time. as_of = the posting time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Db } from './db';
import { resolveTeam } from './kalshi';
import { type Fact, matchPlayer, rosterFor, sha1, storeFacts } from './news';

export const OFFICIAL_MODEL = 'availability-report';

const Row = z.object({ pos: z.string().nullable(), jersey: z.string().nullable(), name: z.string(), status: z.string(), exempt: z.string().nullable() });
const Team = z.object({ team: z.string(), opponent: z.string().nullable(), rows: z.array(Row) });
const Game = z.object({
  game_key: z.string(),
  report_type: z.string().nullable(),
  publish_date: z.string().nullable(),
  posted_time: z.string().nullable(),
  time_zone: z.string().nullable(),
  kickoff_date: z.string().nullable(),
  kickoff_time: z.string().nullable(),
  location: z.string().nullable(),
  neutral: z.boolean(),
  region: z.union([z.string(), z.number()]).nullable().optional(),
  teams: z.array(Team),
});
export const AvailabilityFileSchema = z.object({ source: z.string(), page: z.string().nullable(), fetched_at: z.string(), games: z.array(Game) });
export type AvailabilityGame = z.infer<typeof Game>;
export type AvailabilityTeam = z.infer<typeof Team>;

export function factPosition(code: string | null): Fact['position'] {
  const c = (code ?? '').toUpperCase();
  if (c.startsWith('G') || c === 'PG' || c === 'SG') return 'G';
  if (c.startsWith('F') || c === 'SF' || c === 'PF') return 'F';
  if (c === 'C') return 'C';
  return 'unknown';
}

/** Report status -> fact status; null for anything not stored. */
export function factStatus(status: string): Fact['status'] | null {
  const s = status.trim().toLowerCase();
  if (s === 'out') return 'out';
  if (s.startsWith('out - (1st half)') || s.startsWith('out (1st half)')) return 'limited';
  if (s === 'doubtful') return 'doubtful';
  if (s === 'questionable' || s === 'game time decision' || s === 'game-time decision') return 'questionable';
  if (s === 'probable') return 'probable';
  if (s === 'available') return 'available';
  return null;
}

const ZONES: Record<string, string> = { CT: 'America/Chicago', ET: 'America/New_York', MT: 'America/Denver', PT: 'America/Los_Angeles' };

/** Local wall time in a conference time zone -> ISO UTC. */
export function localToUtc(date: string, time: string, zone: string | null): string {
  const tz = ZONES[(zone ?? 'CT').toUpperCase()] ?? 'America/Chicago';
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi, s] = time.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi, s || 0);
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(new Date(t))
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return new Date(t).toISOString();
}

/** Drop a leading jersey ("#1 Jay Rodgers", in files saved before the fetcher split it) and quoted nicknames. */
export const cleanName = (name: string) => name.replace(/^#\S+\s+/, '').replace(/\s*["“][^"”]*["”]\s*/g, ' ').replace(/\s+/g, ' ').trim();

export interface TeamReport {
  url: string;
  title: string;
  channel: string;
  as_of: string;
  facts: Fact[];
}

/** One team's rows from one report -> facts. `keepAvailable(name)`: store an "Available" row only when it clears something. */
export function teamReportFacts(source: string, page: string | null, g: AvailabilityGame, t: AvailabilityTeam, keepAvailable: (name: string) => boolean): TeamReport | null {
  if (!g.publish_date || !g.posted_time) return null;
  const as_of = localToUtc(g.publish_date, g.posted_time, g.time_zone);
  const type = g.report_type ?? 'Report';
  const vs = t.opponent ? ` vs ${t.opponent}` : '';
  const when = `${g.publish_date} ${g.posted_time.slice(0, 5)} ${g.time_zone ?? 'CT'}`;
  const facts: Fact[] = [];
  for (const r of t.rows) {
    const status = factStatus(r.status);
    if (!status) continue;
    const name = cleanName(r.name);
    if (status === 'available' && !keepAvailable(name)) continue;
    const longTerm = r.exempt === 'Out';
    facts.push({
      team: t.team,
      player: name,
      position: factPosition(r.pos),
      status,
      scope: longTerm ? 'season' : 'game',
      game_ref: longTerm ? 'season' : 'upcoming',
      detail: `${r.status} on the ${source} ${type.toLowerCase()} availability report (${when}) for ${g.kickoff_date ?? 'the game'}${vs}.`,
      confidence: 1,
      timestamp_sec: 0,
    });
  }
  return {
    url: `${page ?? `availability:${source}`}#${g.game_key}-${t.team.replace(/\W+/g, '-')}-${type}-${g.publish_date}T${g.posted_time}`,
    title: `${source} ${type} availability report: ${t.team}${vs} (${g.kickoff_date ?? ''})`.trim(),
    channel: `${source} availability report`,
    as_of,
    facts,
  };
}

export function listReportFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listReportFiles(path.join(dir, e.name)) : e.name.endsWith('.json') ? [path.join(dir, e.name)] : [])).sort();
}

/**
 * Store every team report in the files not seen before (news_runs by url + file hash). Teams that do not resolve to a
 * CBBD school are returned, not stored, so an alias can be added (config/team-aliases.json `kalshi`). Returns counts.
 */
export function ingestReports(db: Db, files: string[], season: number, aliases: Record<string, string>): { reports: number; facts: number; skipped: number; unmapped: string[] } {
  const schools = db.prepare('SELECT school FROM teams').pluck().all() as string[];
  const teamId = db.prepare('SELECT team_id FROM teams WHERE school = ?').pluck();
  const priorBad = db.prepare(`SELECT COUNT(*) FROM news_facts WHERE team_id = ? AND athlete_id = ? AND status NOT IN ('available', 'returning', 'unknown') AND as_of >= ? AND as_of < ?`).pluck();
  const seen = db.prepare('SELECT sha1 FROM news_runs WHERE source_url = ?').pluck();
  const out = { reports: 0, facts: 0, skipped: 0, unmapped: [] as string[] };
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const rep = AvailabilityFileSchema.parse(JSON.parse(text));
    const hash = sha1(text);
    for (const g of rep.games)
      for (const t of g.teams) {
        const school = resolveTeam(t.team, schools, aliases);
        if (!school) {
          if (!out.unmapped.includes(t.team)) out.unmapped.push(t.team);
          continue;
        }
        const id = teamId.get(school) as number;
        const roster = rosterFor(db, season, id);
        const r = teamReportFacts(rep.source, rep.page, g, { ...t, team: school }, (name) => {
          const p = matchPlayer(roster, name);
          if (!p || !g.publish_date || !g.posted_time) return false;
          const at = localToUtc(g.publish_date, g.posted_time, g.time_zone);
          return (priorBad.get(id, p.athleteId, new Date(Date.parse(at) - 21 * 86_400_000).toISOString(), at) as number) > 0;
        });
        if (!r) continue;
        if (seen.get(r.url) === hash) {
          out.skipped++;
          continue;
        }
        out.facts += storeFacts(db, { title: r.title, channel: r.channel, url: r.url, as_of: r.as_of }, r.facts, season, aliases, {
          file: path.basename(file), sha1: hash, windows: 0, input_tokens: 0, output_tokens: 0, model: OFFICIAL_MODEL,
        });
        out.reports++;
      }
  }
  return out;
}
