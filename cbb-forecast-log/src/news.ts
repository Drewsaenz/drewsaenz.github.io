/**
 * Transcripts and articles -> player availability facts (`news_facts`), ported from cfb-forecast-log's src/news.ts.
 *
 * TranscriptGPT saves college basketball shows ("cbb shows") and injury-relevant articles ("cbb rss news") into
 * data/transcripts/. Each file is cut into windows, only windows that mention availability go to Claude (Haiku, structured
 * output), and the facts are stored with the team and player resolved to CBBD names. Facts only: picks and opinions are
 * dropped, so nothing here scores a human's judgment.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { Db } from './db';
import { resolveTeam } from './kalshi';

export const NEWS_MODEL = 'claude-haiku-5-5';

export interface Meta {
  title: string;
  channel: string | null;
  url: string;
  as_of: string;
}
interface Line {
  t: number;
  text: string;
}

function frontMatter(md: string): { fm: Record<string, string>; body: string } {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { fm: {}, body: md };
  const fm: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    fm[line.slice(0, i).trim()] = v;
  }
  return { fm, body: m[2] };
}

export function parseFile(md: string, file = ''): { meta: Meta; lines: Line[] } {
  const { fm, body } = frontMatter(md);
  const lines: Line[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const m = raw.match(/^\[(\d+(?::\d{2}){1,2})\]\s*(.*)$/);
    if (!m) continue;
    const text = m[2].replace(/^>>\s*/, '').replace(/\[(music|laughter|applause)\]/gi, '').trim();
    if (text) lines.push({ t: m[1].split(':').map(Number).reduce((a, p) => a * 60 + p, 0), text });
  }
  if (lines.length === 0) {
    let i = 0;
    for (const raw of body.split(/\r?\n/)) {
      const text = raw.replace(/^#+\s*/, '').trim();
      if (text) lines.push({ t: i++, text });
    }
  }
  const when = [fm.published, fm.saved].find((s) => s && !Number.isNaN(Date.parse(s)));
  return {
    meta: {
      title: fm.title ?? path.basename(file, '.md'),
      channel: fm.channel ?? null,
      url: fm.url ?? (fm.video_id ? `https://www.youtube.com/watch?v=${fm.video_id}` : `file://${file}`),
      as_of: when ? new Date(when).toISOString() : new Date(fs.existsSync(file) ? fs.statSync(file).mtimeMs : Date.now()).toISOString(),
    },
    lines,
  };
}

export const AVAILABILITY_RE =
  /\b(injur\w*|ruled out|out (for|indefinitely|tonight|again)|questionable|doubtful|probable|suspend\w*|walking boot|surgery|concussion|won'?t play|will not play|not going to play|did ?n[o']t (play|dress|travel)|street clothes|expected (to play|back)|good to go|game[- ]time decision|day[- ]to[- ]day|week[- ]to[- ]week|(will|could|may|might) miss|miss(ed|es|ing)? (the|this|a|another|his|their) (game|games|time|week)|sidelined|season[- ]ending|out for the (season|year)|ankle|knee|foot injury|hamstring|illness|sprain|torn|redshirt|ineligible|eligib\w*|cleared|returns?|back from|starting lineup|start(s|ing)? in place|without (him|his|their|star)|fired|interim|left the game|did not return)\b/i;

export function relevantWindows(lines: Line[], size = 40, stride = 30): { start: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i += stride) {
    const chunk = lines.slice(i, i + size);
    if (!chunk.length) break;
    const w = { start: chunk[0].t, end: chunk[chunk.length - 1].t, text: chunk.map((l) => l.text).join(' ') };
    if (AVAILABILITY_RE.test(w.text)) {
      const last = out[out.length - 1];
      if (last && w.start <= last.end) {
        last.end = Math.max(last.end, w.end);
        last.text = lines.filter((l) => l.t >= last.start && l.t <= last.end).map((l) => l.text).join(' ');
      } else out.push(w);
    }
    if (i + size >= lines.length) break;
  }
  return out;
}

export const STATUSES = ['out', 'doubtful', 'questionable', 'probable', 'available', 'returning', 'limited', 'unknown'] as const;
export const FactSchema = z.object({
  team: z.string().describe('Full school name as commonly written, e.g. "North Carolina", "UConn", "Saint Mary\'s". Men\'s team only.'),
  player: z.string().nullable().describe('Player or coach name; null for a position group.'),
  position: z.enum(['G', 'F', 'C', 'coach', 'unknown']),
  status: z.enum(STATUSES),
  scope: z.enum(['game', 'weeks', 'season', 'unknown']).describe('How long the status applies.'),
  game_ref: z
    .enum(['upcoming', 'previous', 'season', 'unknown'])
    .describe('"upcoming" = the team\'s next game; "previous" = a game already played (a recap: "left the game", "did not play Tuesday", "played through it"); "season" = the rest of the season; "unknown" if unclear.'),
  detail: z.string().describe('One sentence paraphrase or short quote, naming who said it if a coach or official report.'),
  confidence: z.number().min(0).max(1).describe('1.0 = coach, school or official availability report; 0.7 = beat reporter stating it; 0.4 = expectation; 0.2 = speculation.'),
  timestamp_sec: z.number().int().describe('Approximate second (or paragraph number in an article) where this was said.'),
});
export type Fact = z.infer<typeof FactSchema>;
const FactsSchema = z.object({ facts: z.array(FactSchema) });

const SYSTEM = `You extract player and coach AVAILABILITY FACTS from men's college basketball podcasts (auto-generated captions) and news articles.

Return only statements about whether a specific player or coach will or will not be available for a game: injuries, illness, suspensions, eligibility rulings, redshirts, transfers leaving the team, who is starting or moved to the bench, who returned, who left a game and did not come back, official availability-report designations (out, doubtful, questionable, probable, game-time decision = questionable). Coaching changes are facts with position "coach" (fired, resigned, suspended: status "out"; interim or replacement: "available"); start the detail with the role.

Rules:
- Facts only. Ignore picks, predictions, betting talk, rankings, recruiting, NBA draft talk, women's basketball, and other sports.
- A preview that retells an earlier season is history: return nothing for it. Only players on the team this season.
- Use the full school name. Resolve nicknames and pronouns from context ("the Heels" -> "North Carolina").
- Captions misspell names; correct them when the identity is clear, else keep the spoken form.
- One fact per player per status.
- game_ref: a statement about a game already played ("he sat out Tuesday's win", "left with an ankle injury in the first half") is "previous", even if it hints at the next game. "upcoming" only when the speaker is talking about the next game. Season-ending injuries, transfers and firings are "season".
- No availability facts in a segment: return an empty list.`;

export async function extractFacts(client: Anthropic, meta: Meta, ws: { start: number; text: string }[], model = NEWS_MODEL) {
  const out = { facts: [] as Fact[], input_tokens: 0, output_tokens: 0 };
  const batches: (typeof ws)[] = [];
  let cur: typeof ws = [];
  let size = 0;
  for (const w of ws) {
    if (cur.length && size + w.text.length > 24_000) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(w);
    size += w.text.length;
  }
  if (cur.length) batches.push(cur);
  for (const b of batches) {
    const user = `Source: "${meta.title}" (${meta.channel ?? 'unknown'}). Published on or before ${meta.as_of.slice(0, 10)}.\n\n${b.map((w, i) => `### Segment ${i + 1} (at ${w.start})\n${w.text}`).join('\n\n')}`;
    const r = await client.messages.parse({ model, max_tokens: 8000, system: SYSTEM, messages: [{ role: 'user', content: user }], output_config: { format: zodOutputFormat(FactsSchema), effort: 'low' } });
    out.input_tokens += r.usage.input_tokens;
    out.output_tokens += r.usage.output_tokens;
    if (r.parsed_output) out.facts.push(...r.parsed_output.facts);
  }
  return out;
}

// ---- name resolution ----

const clean = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]/g, '').replace(/\b(jr|sr|ii|iii|iv)\b/g, '').replace(/\s+/g, ' ').trim();

/** One team's players this season, from player_season_stats. */
export function rosterFor(db: Db, season: number, teamId: number): { athleteId: number; name: string }[] {
  return db.prepare('SELECT athlete_id AS athleteId, name FROM player_season_stats WHERE season = ? AND team_id = ?').all(season, teamId) as { athleteId: number; name: string }[];
}

/** Exact (accent and suffix blind) name, else a unique last name with a matching first initial. */
export function matchPlayer(roster: { athleteId: number; name: string }[], name: string | null): { athleteId: number; name: string } | null {
  if (!name) return null;
  const n = clean(name);
  const exact = roster.filter((p) => clean(p.name) === n);
  if (exact.length === 1) return exact[0];
  const parts = n.split(' ');
  if (parts.length < 2) {
    const byLast = roster.filter((p) => clean(p.name).split(' ').pop() === n);
    return byLast.length === 1 ? byLast[0] : null;
  }
  const [first, last] = [parts[0], parts[parts.length - 1]];
  const hits = roster.filter((p) => {
    const q = clean(p.name).split(' ');
    return q[q.length - 1] === last && q[0][0] === first[0];
  });
  return hits.length === 1 ? hits[0] : null;
}

export const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex');

export function listFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : [])).sort();
}

export function storeFacts(db: Db, meta: Meta, facts: Fact[], season: number, teamAliases: Record<string, string>, run: { file: string; sha1: string; windows: number; input_tokens: number; output_tokens: number; model: string }): number {
  const teams = db.prepare('SELECT team_id, school FROM teams').all() as { team_id: number; school: string }[];
  const schools = teams.map((t) => t.school);
  const idOf = new Map(teams.map((t) => [t.school, t.team_id]));
  const schoolOf = new Map(teams.map((t) => [t.team_id, t.school]));
  const byName = new Map<string, number[]>();
  for (const p of db.prepare('SELECT DISTINCT team_id, name FROM player_season_stats WHERE season = ?').all(season) as { team_id: number; name: string }[]) {
    const k = clean(p.name);
    byName.set(k, [...(byName.get(k) ?? []), p.team_id]);
  }
  const now = new Date().toISOString();
  const ins = db.prepare(`INSERT OR IGNORE INTO news_facts (source_url, source_channel, source_title, as_of, team_raw, team, team_id, player, player_raw, athlete_id, position, status, scope, game_ref, detail, confidence, timestamp_sec, extracted_at, model)
    VALUES (@source_url, @source_channel, @source_title, @as_of, @team_raw, @team, @team_id, @player, @player_raw, @athlete_id, @position, @status, @scope, @game_ref, @detail, @confidence, @timestamp_sec, @extracted_at, @model)`);
  const runSt = db.prepare(`INSERT INTO news_runs (source_url, file, sha1, windows, facts, input_tokens, output_tokens, processed_at, model) VALUES (@source_url, @file, @sha1, @windows, @facts, @input_tokens, @output_tokens, @processed_at, @model)
    ON CONFLICT(source_url) DO UPDATE SET file = excluded.file, sha1 = excluded.sha1, windows = excluded.windows, facts = excluded.facts, input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens, processed_at = excluded.processed_at, model = excluded.model`);
  let n = 0;
  db.transaction(() => {
    for (const f of facts) {
      let team = resolveTeam(f.team, schools, teamAliases);
      // RotoWire blurbs often name no team: take it from the player when exactly one D-I player this season has that name.
      if (!team && f.player && f.position !== 'coach') {
        const hits = byName.get(clean(f.player)) ?? [];
        if (hits.length === 1) team = schoolOf.get(hits[0]) ?? null;
      }
      const teamId = team ? idOf.get(team)! : null;
      const p = teamId !== null && f.position !== 'coach' ? matchPlayer(rosterFor(db, season, teamId), f.player) : null;
      n += ins.run({
        source_url: meta.url, source_channel: meta.channel, source_title: meta.title, as_of: meta.as_of, team_raw: f.team, team, team_id: teamId,
        player: p?.name ?? f.player, player_raw: f.player, athlete_id: p?.athleteId ?? null, position: f.position, status: f.status, scope: f.scope,
        game_ref: f.game_ref, detail: f.detail, confidence: f.confidence, timestamp_sec: f.timestamp_sec, extracted_at: now, model: run.model,
      }).changes;
    }
    runSt.run({ source_url: meta.url, ...run, facts: n, processed_at: now });
  })();
  return n;
}

export function alreadyProcessed(db: Db, url: string, hash: string): boolean {
  const r = db.prepare('SELECT sha1, windows FROM news_runs WHERE source_url = ?').get(url) as { sha1: string; windows: number } | undefined;
  return r?.sha1 === hash && r.windows >= 0;
}
