/**
 * Transcript -> structured availability facts.
 *
 * Pipeline: parse a scraped YouTube transcript (.md with YAML front matter and
 * [m:ss] timestamped lines) -> cut it into overlapping windows -> keep only the
 * windows that mention availability (injuries, depth chart, suspensions) ->
 * send those to Claude with a strict schema -> store facts in `news_facts`.
 *
 * Only facts are kept. Predictions, picks and opinions are discarded so the
 * forecast log never scores a human's or an AI's judgment.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { Db } from './db';
import { log } from './log';
import { sameName } from './model/v2';
import { factPositionOf, fullName, rosterMatch, type RosterIndex } from './players';
import { resolveTeam } from './teams';

// Haiku, as the hourly cron runs it. A bare manual run on Opus spent a fresh top-up in minutes (2026-12-07).
export const NEWS_MODEL = 'claude-haiku-5-5';

// ------------------------------------------------------------ transcript parsing

export interface TranscriptMeta {
  title: string;
  channel: string | null;
  url: string;
  video_id: string | null;
  /** Best available "when was this said" timestamp (ISO). */
  as_of: string;
  as_of_source: 'published' | 'saved' | 'unknown';
  duration_sec: number | null;
}

export interface TranscriptLine {
  t: number; // seconds into the video
  text: string;
}

export interface Transcript {
  meta: TranscriptMeta;
  lines: TranscriptLine[];
}

function parseFrontMatter(md: string): { fm: Record<string, string>; body: string } {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { fm: {}, body: md };
  const fm: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    fm[key] = val;
  }
  return { fm, body: m[2] };
}

function toSeconds(stamp: string): number {
  const parts = stamp.split(':').map(Number);
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

export function parseTranscript(md: string, file = ''): Transcript {
  const { fm, body } = parseFrontMatter(md);
  const lines: TranscriptLine[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const m = raw.match(/^\[(\d+(?::\d{2}){1,2})\]\s*(.*)$/);
    if (!m) continue;
    const text = m[2].replace(/^>>\s*/, '').replace(/\[(music|laughter|applause|snorts|clears throat)\]/gi, '').trim();
    if (text) lines.push({ t: toSeconds(m[1]), text });
  }
  // Articles and forum posts have no timestamps: treat each non-empty line as a
  // "line" with its paragraph index as the position, so windowing still works.
  if (lines.length === 0) {
    let i = 0;
    for (const raw of body.split(/\r?\n/)) {
      const text = raw.replace(/^#+\s*/, '').trim();
      if (text) lines.push({ t: i++, text });
    }
  }
  // Prefer a real publish date if the scraper recorded one; fall back to the scrape time.
  const published = fm.published ?? fm.published_at ?? fm.upload_date ?? fm.date;
  let as_of = '';
  let as_of_source: TranscriptMeta['as_of_source'] = 'unknown';
  if (published && !Number.isNaN(Date.parse(normalizeDate(published)))) {
    as_of = new Date(normalizeDate(published)).toISOString();
    as_of_source = 'published';
  } else if (fm.saved && !Number.isNaN(Date.parse(fm.saved))) {
    as_of = new Date(fm.saved).toISOString();
    as_of_source = 'saved';
  }
  return {
    meta: {
      title: fm.title ?? path.basename(file, '.md'),
      channel: fm.channel ?? null,
      url: fm.url ?? (fm.video_id ? `https://www.youtube.com/watch?v=${fm.video_id}` : `file://${file}`),
      video_id: fm.video_id ?? null,
      as_of,
      as_of_source,
      duration_sec: fm.duration_sec ? Number(fm.duration_sec) : null,
    },
    lines,
  };
}

/** yt-dlp style 20261031 -> 2026-10-31 */
function normalizeDate(s: string): string {
  const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
}

// ------------------------------------------------------------ windowing + filter

export interface Window {
  start_sec: number;
  end_sec: number;
  text: string;
}

export const AVAILABILITY_RE =
  /\b(injur\w*|out for|ruled out|questionable|doubtful|probable|suspend\w*|sling|walking boot|surgery|concussion|won'?t play|will not play|not going to play|expected to (play|start)|expected back|good to go|game[- ]time decision|backup (quarterback|qb)|third[- ]string|starting (quarterback|qb|lineup)|depth chart|practiced|did not practice|didn'?t practice|limited|returning|back from|availability report|injury report|knocked out|left the game|did not return|didn'?t return|season[- ]ending|out for the (season|year)|out indefinitely|(will|could|may|might) miss|miss(ed|ing)? (the|this|a|another|some) (game|time|week)|day[- ]to[- ]day|week[- ]to[- ]week|banged up|hurt|bandag\w*|brace|cast|crutch\w*|bleed\w*|sore|tweak\w*|trending (toward|towards|in the right)|pitch count|street clothes|not 100|cleared|full go|full participant|fired|dismissed|let go|parted ways|interim|offensive coordinator|defensive coordinator|play-?call\w*|new (oc|dc))\b/i;

export function windows(lines: TranscriptLine[], size = 40, stride = 30): Window[] {
  const out: Window[] = [];
  for (let i = 0; i < lines.length; i += stride) {
    const chunk = lines.slice(i, i + size);
    if (chunk.length === 0) break;
    out.push({ start_sec: chunk[0].t, end_sec: chunk[chunk.length - 1].t, text: chunk.map((l) => l.text).join(' ') });
    if (i + size >= lines.length) break;
  }
  return out;
}

/** Keep windows that mention availability, then merge ones that overlap or touch. */
export function relevantWindows(lines: TranscriptLine[]): Window[] {
  const hits = windows(lines).filter((w) => AVAILABILITY_RE.test(w.text));
  const merged: Window[] = [];
  for (const w of hits) {
    const last = merged[merged.length - 1];
    if (last && w.start_sec <= last.end_sec) {
      // Rebuild the merged text from the underlying lines to avoid duplicating the overlap.
      last.end_sec = Math.max(last.end_sec, w.end_sec);
      last.text = lines
        .filter((l) => l.t >= last.start_sec && l.t <= last.end_sec)
        .map((l) => l.text)
        .join(' ');
    } else {
      merged.push({ ...w });
    }
  }
  return merged;
}

// ------------------------------------------------------------ extraction

export const ROLES = ['starter', 'benched', 'competition', 'none'] as const;
export type Role = (typeof ROLES)[number];

export const FactSchema = z.object({
  team: z.string().describe('Full team name as commonly written, e.g. "Mississippi State", "Texas", "Ohio State". Never an abbreviation.'),
  player: z.string().nullable().describe('Player or coach name as spoken; null if the fact is about a position group.'),
  position: z.enum(['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'EDGE', 'LB', 'DB', 'K', 'P', 'coach', 'unknown']),
  status: z.enum(['out', 'doubtful', 'questionable', 'probable', 'available', 'returning', 'limited', 'unknown']),
  scope: z.enum(['game', 'weeks', 'season', 'unknown']).describe('How long the status applies.'),
  game_ref: z
    .enum(['upcoming', 'previous', 'season', 'unknown'])
    .describe('Which game the statement is about: "upcoming" = the team\'s next game; "previous" = a game already played (a recap, e.g. "left the game", "played through it", "missed last week"); "season" = the rest of the season; "unknown" if unclear.'),
  role: z
    .enum(ROLES)
    .describe('A coach\'s lineup decision for the next game, separate from health: "benched" = a healthy player lost his starting job or will not start by the coach\'s choice; "starter" = named or reported as the starter for the next game (including a backup taking over); "competition" = the coach says the starting job is open or undecided; "none" for everything else, including injuries.'),
  detail: z.string().describe('One sentence paraphrase or short quote of what was said, including who said it if a coach was quoted.'),
  confidence: z.number().min(0).max(1).describe('1.0 = stated as fact by a coach or official report; 0.5 = beat reporter expectation; 0.2 = speculation.'),
  timestamp_sec: z.number().int().describe('Approximate second in the video where this was said.'),
});
/** role is optional in code (hand-written imports and facts built before 2026-11-23 omit it); the extractor always sets it. */
export type Fact = Omit<z.infer<typeof FactSchema>, 'role'> & { role?: Role };

const FactsSchema = z.object({ facts: z.array(FactSchema) });

const SYSTEM = `You extract player and coach AVAILABILITY FACTS from auto-generated transcripts of college football podcasts.

Return only statements about whether a specific player, coach, or position group will or will not be available for a game: injuries, suspensions, depth-chart changes, who is starting, who returned, who left a game and did not come back, official availability-report designations (out, doubtful, questionable, probable).

Also return coaching staff changes as facts with position "coach": a head coach, coordinator or play-caller fired, resigned, suspended or reassigned (status "out", scope "season" unless stated otherwise), and whoever replaces them, including interim coaches and a new play-caller (status "available"). Start the detail with the role, e.g. "Offensive coordinator ... was fired" or "Interim head coach ... will coach Saturday".

Rules:
- Facts only. Ignore predictions, picks, opinions about how good a player is, recruiting news, and anything about past seasons.
- Previews often retell an earlier meeting between the two teams ("in the 2024 title game the starter was hurt and his backup came in to win it"). That is history, not availability: return nothing for it, even when it names an injury. Only return a player who is on the team this season.
- Use the full team name. Resolve pronouns and nicknames from context ("the Horns" -> "Texas", "the Bulldogs" in a Texas vs Mississippi State preview -> "Mississippi State").
- Auto-captions misspell names. Correct obvious misspellings when the identity is clear from context; otherwise keep the spoken form.
- One fact per player per status. If the same fact is repeated, return it once.
- Set game_ref carefully. A statement about what happened in a game already played ("left in the third quarter", "played through an ankle injury in the win", "was out last week") is "previous", even if it implies something about next week. Only use "upcoming" when the speaker is talking about the next game ("ruled out for Saturday", "expected to start against LSU", listed on this week's availability report). Season-ending injuries and firings are "season".
- Set role only for a lineup decision, never for an injury. "Hart will start in place of Reed" is two facts: Hart role "starter", Reed role "benched". "The coach has not decided who starts" is role "competition" for each quarterback named (player null if none is named). A player pulled during a game already played is game_ref "previous"; when the statement also says who starts the next game, set game_ref by that forward-looking part ("upcoming"). The status field keeps describing health only as before; role does not change how you fill it.
- If a segment contains no availability facts, return an empty list.`;

export interface ExtractResult {
  facts: Fact[];
  input_tokens: number;
  output_tokens: number;
  refused: number;
}

/** Group windows into batches of roughly `maxChars` characters so one call covers several segments. */
export function batchWindows(ws: Window[], maxChars = 24_000): Window[][] {
  const batches: Window[][] = [];
  let cur: Window[] = [];
  let size = 0;
  for (const w of ws) {
    if (cur.length && size + w.text.length > maxChars) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(w);
    size += w.text.length;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

export async function extractFacts(client: Anthropic, meta: TranscriptMeta, ws: Window[], model = NEWS_MODEL): Promise<ExtractResult> {
  const result: ExtractResult = { facts: [], input_tokens: 0, output_tokens: 0, refused: 0 };
  for (const batch of batchWindows(ws)) {
    const segments = batch.map((w, i) => `### Segment ${i + 1} (starts at ${w.start_sec}s)\n${w.text}`).join('\n\n');
    const user = `Show: "${meta.title}" on ${meta.channel ?? 'unknown channel'}.\nRecorded on or before ${meta.as_of.slice(0, 10)}.\n\n${segments}`;
    const response = await client.messages.parse({
      model,
      max_tokens: 16000,
      system: SYSTEM,
      messages: [{ role: 'user', content: user }],
      output_config: { format: zodOutputFormat(FactsSchema), effort: 'low' },
    });
    result.input_tokens += response.usage.input_tokens;
    result.output_tokens += response.usage.output_tokens;
    if (response.stop_reason === 'refusal') {
      result.refused += 1;
      log.warn(`news: model declined a segment of "${meta.title}" (${response.stop_details?.category ?? 'no category'})`);
      continue;
    }
    if (!response.parsed_output) {
      log.warn(`news: unparseable output for a segment of "${meta.title}" (stop_reason=${response.stop_reason})`);
      continue;
    }
    result.facts.push(...response.parsed_output.facts);
  }
  return result;
}

const GAME_REFS = ['upcoming', 'previous', 'season', 'unknown'] as const;
export type GameRef = (typeof GAME_REFS)[number];
const GameRefBatch = z.object({ items: z.array(z.object({ id: z.number().int(), game_ref: z.enum(GAME_REFS) })) });

const GAME_REF_SYSTEM = `You classify one-sentence college football availability notes by WHICH GAME each note is about.

- "upcoming": the team's next game ("ruled out for Saturday", "expected to start against LSU", "listed questionable on this week's availability report", "will miss the game").
- "previous": a game already played, i.e. a recap ("left the game in the third quarter", "played through an ankle injury in the win", "was out last week", "did not return", "was helped off the field").
- "season": the rest of the season or longer ("out for the season", "season-ending surgery", "fired", "named interim head coach for the remainder of the season").
- "unknown": cannot tell.

Return one item per input id, in any order.`;

/**
 * Tag already-stored facts (written before game_ref existed) with the game
 * they describe, from their detail text. Short inputs, so ~80 per call.
 */
export async function classifyGameRefs(client: Anthropic, items: { id: number; detail: string }[], model = NEWS_MODEL): Promise<{ tags: Map<number, GameRef>; input_tokens: number; output_tokens: number }> {
  const tags = new Map<number, GameRef>();
  let input_tokens = 0;
  let output_tokens = 0;
  for (let i = 0; i < items.length; i += 80) {
    const batch = items.slice(i, i + 80);
    const user = batch.map((x) => `${x.id}: ${x.detail.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
    const response = await client.messages.parse({
      model,
      max_tokens: 8000,
      system: GAME_REF_SYSTEM,
      messages: [{ role: 'user', content: user }],
      output_config: { format: zodOutputFormat(GameRefBatch), effort: 'low' },
    });
    input_tokens += response.usage.input_tokens;
    output_tokens += response.usage.output_tokens;
    if (response.stop_reason === 'refusal' || !response.parsed_output) {
      log.warn(`news: game_ref batch ${i / 80 + 1} not classified (stop_reason=${response.stop_reason})`);
      continue;
    }
    const ids = new Set(batch.map((x) => x.id));
    for (const it of response.parsed_output.items) if (ids.has(it.id)) tags.set(it.id, it.game_ref);
  }
  return { tags, input_tokens, output_tokens };
}

const RoleBatch = z.object({ items: z.array(z.object({ id: z.number().int(), role: z.enum(ROLES) })) });

const ROLE_SYSTEM = `You classify one-sentence college football quarterback notes by the LINEUP DECISION they report, separate from health.

- "benched": a healthy quarterback lost his starting job, was pulled for performance, or will not start by the coach's choice ("was benched", "is being replaced as the starter", "the coach moved on from him").
- "starter": the quarterback is named, reported or expected to start a game ("will make his first start", "is expected to start against LSU", "entered as the replacement starter").
- "competition": the coach says the starting job is open or undecided ("has not decided who starts", "the competition is ongoing", "status as the starter is up for debate").
- "none": everything else, including every note that is only about an injury, a return from injury, playing time already in the past with no lineup decision, or performance.

A note that says one quarterback replaces another is about the player the note is filed under: each line starts with that player's name (or "(no name)").

Return one item per input id, in any order.`;

/** Tag already-stored quarterback facts (written before role existed) from their detail text. ~80 per call. */
export async function classifyRoles(client: Anthropic, items: { id: number; player: string | null; detail: string }[], model = NEWS_MODEL): Promise<{ tags: Map<number, Role>; input_tokens: number; output_tokens: number }> {
  const tags = new Map<number, Role>();
  let input_tokens = 0;
  let output_tokens = 0;
  for (let i = 0; i < items.length; i += 80) {
    const batch = items.slice(i, i + 80);
    const user = batch.map((x) => `${x.id}: [${x.player ?? '(no name)'}] ${x.detail.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
    const response = await client.messages.parse({
      model,
      max_tokens: 8000,
      system: ROLE_SYSTEM,
      messages: [{ role: 'user', content: user }],
      output_config: { format: zodOutputFormat(RoleBatch), effort: 'low' },
    });
    input_tokens += response.usage.input_tokens;
    output_tokens += response.usage.output_tokens;
    if (response.stop_reason === 'refusal' || !response.parsed_output) {
      log.warn(`news: role batch ${i / 80 + 1} not classified (stop_reason=${response.stop_reason})`);
      continue;
    }
    const ids = new Set(batch.map((x) => x.id));
    for (const it of response.parsed_output.items) if (ids.has(it.id)) tags.set(it.id, it.role);
  }
  return { tags, input_tokens, output_tokens };
}

/** Official availability-report facts need no model: upcoming, or season when stored with season scope. Returns rows updated. */
export function tagOfficialGameRefs(db: Db): number {
  return db
    .prepare(`UPDATE news_facts SET game_ref = CASE WHEN scope = 'season' THEN 'season' ELSE 'upcoming' END WHERE game_ref IS NULL AND model = 'availability-report'`)
    .run().changes;
}

// ------------------------------------------------------------ storage

export interface StoredFact extends Fact {
  team_resolved: string | null;
  /** Name as extracted, when `player` was replaced by the roster name. */
  player_raw?: string | null;
}

/** Replace each fact's player with the team's roster name where it resolves (see src/players.ts). */
export function resolveFactPlayers(facts: StoredFact[], roster: RosterIndex): StoredFact[] {
  return facts.map((f) => {
    const p = rosterMatch(roster, f.team_resolved, f.player, f.position);
    if (!p) return { ...f, player_raw: f.player };
    // The roster's position beats the extractor's guess (a caption-garbled running back labeled QB).
    const pos = (factPositionOf(p.position) as Fact['position'] | null) ?? f.position;
    return { ...f, player_raw: f.player, player: fullName(p), position: pos };
  });
}

export function resolveFactTeams(facts: Fact[], aliases: Record<string, string>, canonical: Set<string>): StoredFact[] {
  return facts.map((f) => {
    const candidate = resolveTeam(f.team, aliases);
    return { ...f, team_resolved: canonical.has(candidate) ? candidate : null };
  });
}

export function sha1(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex');
}

/**
 * A transcript counts as processed when its stored hash matches and the run
 * produced at least one window. Runs that found nothing are re-checked each
 * time (cheap: no API call unless the keyword filter now matches), so a wider
 * filter can pick up files an earlier filter skipped.
 */
export function alreadyProcessed(db: Db, url: string, hash: string): boolean {
  const row = db.prepare('SELECT sha1, windows FROM news_runs WHERE source_url = ?').get(url) as { sha1: string; windows: number } | undefined;
  return row?.sha1 === hash && row.windows > 0;
}

export function storeFacts(db: Db, meta: TranscriptMeta, facts: StoredFact[], run: { file: string; sha1: string; windows: number; input_tokens: number; output_tokens: number; model: string }): number {
  const now = new Date().toISOString();
  const ins = db.prepare(`
    INSERT OR IGNORE INTO news_facts (source_url, source_channel, source_title, as_of, team_raw, team, player, player_raw, position, status, scope, game_ref, role, detail, confidence, timestamp_sec, extracted_at, model)
    VALUES (@source_url, @source_channel, @source_title, @as_of, @team_raw, @team, @player, @player_raw, @position, @status, @scope, @game_ref, @role, @detail, @confidence, @timestamp_sec, @extracted_at, @model)`);
  const runStmt = db.prepare(`
    INSERT INTO news_runs (source_url, file, sha1, windows, facts, input_tokens, output_tokens, processed_at, model)
    VALUES (@source_url, @file, @sha1, @windows, @facts, @input_tokens, @output_tokens, @processed_at, @model)
    ON CONFLICT(source_url) DO UPDATE SET file = excluded.file, sha1 = excluded.sha1, windows = excluded.windows, facts = excluded.facts,
      input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens, processed_at = excluded.processed_at, model = excluded.model`);
  let inserted = 0;
  db.transaction(() => {
    for (const f of facts) {
      inserted += ins.run({
        source_url: meta.url,
        source_channel: meta.channel,
        source_title: meta.title,
        as_of: meta.as_of,
        team_raw: f.team,
        team: f.team_resolved,
        player: f.player,
        player_raw: f.player_raw ?? f.player,
        position: f.position,
        status: f.status,
        scope: f.scope,
        game_ref: f.game_ref ?? 'unknown',
        role: f.role ?? 'none',
        detail: f.detail,
        confidence: f.confidence,
        timestamp_sec: f.timestamp_sec,
        extracted_at: now,
        model: run.model,
      }).changes;
    }
    runStmt.run({ source_url: meta.url, ...run, facts: inserted, processed_at: now });
  })();
  return inserted;
}

export interface RestampResult {
  transcripts: number;
  moved: number;
  unchanged: number;
  noDate: number;
}

/**
 * Re-read each transcript's front matter and, where it now carries a publish
 * date that differs from the stored as_of, move its facts to that date and
 * refresh the content hash so the file is not re-extracted.
 */
export function restampFacts(db: Db, files: string[]): RestampResult {
  const res: RestampResult = { transcripts: 0, moved: 0, unchanged: 0, noDate: 0 };
  const upd = db.prepare('UPDATE news_facts SET as_of = ? WHERE source_url = ? AND as_of <> ?');
  const run = db.prepare('UPDATE news_runs SET sha1 = ?, file = ? WHERE source_url = ?');
  db.transaction(() => {
    for (const file of files) {
      const md = fs.readFileSync(file, 'utf8');
      const t = parseTranscript(md, file);
      if (t.meta.as_of_source !== 'published') {
        res.noDate += 1;
        continue;
      }
      const moved = upd.run(t.meta.as_of, t.meta.url, t.meta.as_of).changes;
      run.run(sha1(md), file, t.meta.url);
      if (moved > 0) {
        res.transcripts += 1;
        res.moved += moved;
      } else {
        res.unchanged += 1;
      }
    }
  })();
  return res;
}

/** Recursively list transcript .md files under a directory. */
export function listTranscripts(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTranscripts(p));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

// ------------------------------------------------------------ reporting

export interface TeamNews {
  team: string;
  facts: { player: string | null; position: string; status: string; scope: string | null; detail: string | null; sources: number; confidence: number | null; as_of: string }[];
}

/** Facts per team in a window of time, with the number of distinct shows that stated each one. */
export function teamNews(db: Db, fromIso: string, toIso: string): TeamNews[] {
  const rows = db
    .prepare(
      `SELECT COALESCE(team, team_raw) AS team, player, position, status, scope, MIN(detail) AS detail, COUNT(DISTINCT source_url) AS sources,
              MAX(confidence) AS confidence, MAX(as_of) AS as_of
         FROM news_facts WHERE as_of >= ? AND as_of <= ?
        GROUP BY COALESCE(team, team_raw), player, position, status, scope
        ORDER BY team, sources DESC, position`,
    )
    .all(fromIso, toIso) as TeamNews['facts'][number][] & { team: string }[];
  const byTeam = new Map<string, TeamNews>();
  for (const r of rows as (TeamNews['facts'][number] & { team: string })[]) {
    if (!byTeam.has(r.team)) byTeam.set(r.team, { team: r.team, facts: [] });
    byTeam.get(r.team)!.facts.push(r);
  }
  return [...byTeam.values()];
}

/** Store each team's starting QB (from startersFromAttempts) so DB-only readers like qbFlags know who starts. */
export function saveStarters(db: Db, season: number, starters: Iterable<{ team: string; player: string; attempts: number; share: number }>, at = new Date().toISOString()): number {
  const up = db.prepare(`INSERT INTO qb_starters (season, team, player, attempts, share, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(season, team) DO UPDATE SET player = excluded.player, attempts = excluded.attempts, share = excluded.share, updated_at = excluded.updated_at`);
  let n = 0;
  for (const s of starters) n += up.run(season, s.team, s.player, Math.round(s.attempts), s.share, at).changes;
  return n;
}

const QB_WEIGHT: Record<string, number> = { out: 4, doubtful: 3, questionable: 2, limited: 1 };

/**
 * Pre-kickoff quarterback availability flags per game, for the board and the
 * report's News check: a team's starting QB whose latest status before kickoff
 * is out or doubtful.
 *
 * - Only facts said after the team's previous game kicked off count (or season-
 *   long statuses from this season), so last week's report can't flag this week.
 * - The latest fact per player wins, so "out" followed by "available" clears it.
 * - Recaps of a game already played (game_ref "previous") are ignored.
 * - When qb_starters knows the team's starter, only he is flagged; backups being
 *   out don't matter. With no starter on file, any QB counts (old behaviour).
 */
export function qbFlags(db: Db): Map<number, string[]> {
  const rows = db
    .prepare(
      `SELECT g.game_id, g.season, g.kickoff_utc, n.team, n.player, n.status, n.scope, n.as_of,
              (SELECT MAX(p.kickoff_utc) FROM games p WHERE n.team IN (p.home_team, p.away_team) AND p.kickoff_utc < g.kickoff_utc) AS prev_kick
         FROM games g JOIN news_facts n ON n.team IN (g.home_team, g.away_team)
        WHERE n.position = 'QB' AND n.player IS NOT NULL AND n.status <> 'unknown' AND COALESCE(n.game_ref, '') <> 'previous'
          AND n.as_of < g.kickoff_utc AND n.as_of >= datetime(g.kickoff_utc, '-30 days')
        ORDER BY g.game_id, n.team, n.as_of DESC`,
    )
    .all() as { game_id: number; season: number; kickoff_utc: string; team: string; player: string; status: string; scope: string | null; as_of: string; prev_kick: string | null }[];
  const starterStmt = db.prepare(`SELECT player FROM qb_starters WHERE season = ? AND team = ?`);
  const starters = new Map<string, string | null>();
  const starterOf = (season: number, team: string) => {
    const k = `${season}|${team}`;
    if (!starters.has(k)) starters.set(k, (starterStmt.get(season, team) as { player: string } | undefined)?.player ?? null);
    return starters.get(k)!;
  };
  // game|team -> player groups (latest first)
  const groups = new Map<string, { game_id: number; team: string; season: number; facts: typeof rows }[]>();
  for (const r of rows) {
    const since = r.prev_kick ?? new Date(Date.parse(r.kickoff_utc) - 8 * 86_400_000).toISOString();
    const fresh = Date.parse(r.as_of) > Date.parse(since) || (r.scope === 'season' && r.as_of.slice(0, 4) === String(r.season));
    if (!fresh) continue;
    const key = `${r.game_id}|${r.team}`;
    if (!groups.has(key)) groups.set(key, []);
    const list = groups.get(key)!;
    const g = list.find((x) => x.facts[0].player === r.player || sameName(x.facts[0].player, r.player));
    if (g) g.facts.push(r);
    else list.push({ game_id: r.game_id, team: r.team, season: r.season, facts: [r] });
  }
  const out = new Map<number, string[]>();
  for (const list of groups.values()) {
    for (const g of list) {
      const starter = starterOf(g.season, g.team);
      if (starter && !(g.facts[0].player === starter || sameName(g.facts[0].player, starter))) continue;
      const latest = g.facts.filter((f) => f.as_of === g.facts[0].as_of);
      const pick = latest.reduce((a, b) => ((QB_WEIGHT[b.status] ?? 0) > (QB_WEIGHT[a.status] ?? 0) ? b : a));
      if (pick.status !== 'out' && pick.status !== 'doubtful') continue;
      if (!out.has(g.game_id)) out.set(g.game_id, []);
      out.get(g.game_id)!.push(`${g.team} QB ${starter ?? pick.player} ${pick.status}`.replace(/\s+/g, ' ').trim());
    }
  }
  return out;
}
