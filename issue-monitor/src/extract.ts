/**
 * Documents -> attributed facts, per watchlist.
 *
 * Pipeline: for one watchlist, take every unprocessed document, keep the windows that mention one of
 * its entities or terms, pack them into batches (several documents per call), send each batch to
 * Claude with a strict schema, and store the facts. The same batches can be dumped to disk and
 * answered by hand instead (windows / import), through the same storage path.
 *
 * Facts only: predictions, analysis and a writer's or host's opinion are discarded.
 */
import fs from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { Watchlist } from './config';
import type { Db } from './db';
import { parseDoc, relevantWindows, sha1, type Doc, type DocFile, type DocMeta } from './docs';
import { log } from './log';
import { matcher, resolveSubject } from './watchlists';

export const EXTRACT_MODEL = 'claude-opus-5-5';

export const KINDS = ['candidacy', 'endorsement', 'fundraising', 'poll', 'advertising', 'statement', 'legislation', 'vote', 'personnel', 'legal', 'event', 'attack', 'other'] as const;

export const FactSchema = z.object({
  segment: z.number().int().describe('The number of the segment this fact comes from.'),
  subject: z.string().describe('The tracked person, organization, bill or topic the fact is about. Use the watchlist\'s own name for it when it is on the list; otherwise the full name as written.'),
  kind: z.enum(KINDS).describe(
    'candidacy = enters, files, withdraws, is recruited or ruled out; endorsement = a named person or group backs or opposes a candidate or measure; fundraising = money raised, spent, on hand, a donor or PAC; poll = a published poll result; advertising = an ad buy or a new ad; statement = an on-the-record position or comment; legislation = a bill filed, heard, amended, passed, signed, vetoed; vote = how a named official voted; personnel = hired, fired, appointed, resigned; legal = lawsuit, investigation, ruling, ethics complaint; event = rally, debate, hearing, town hall held or scheduled; attack = one named party criticizing or accusing another; other = a fact that fits none of these.',
  ),
  actor: z.string().nullable().describe('Who did or said it, when that is someone other than the subject (the endorser, the pollster, the critic, the reporter\'s named source). Null when the subject acted.'),
  tone: z.enum(['supportive', 'critical', 'neutral']).describe('The actor\'s stance toward the subject in this fact. "neutral" when there is no stance or no separate actor.'),
  detail: z.string().describe('One sentence saying what happened or what was said, with numbers and names. No commentary.'),
  quote: z.string().nullable().describe('A short quote copied character for character from the segment, when one carries the fact. Null otherwise. Never reconstruct a quote.'),
  event_date: z.string().nullable().describe('YYYY-MM-DD the thing happened or is scheduled for, when the text states it or it follows from the publish date ("yesterday", "next Tuesday"). Null when unclear.'),
  confidence: z.number().min(0).max(1).describe('1.0 = on the record: a named person\'s own statement, an official filing, vote or result. 0.5 = reported by the outlet, citing sources or documents not shown. 0.2 = rumor, speculation, "is expected to", an unnamed claim.'),
  timestamp_sec: z.number().int().nullable().describe('For a video transcript, the approximate second where it was said. Null for articles and posts.'),
});
export type Fact = z.infer<typeof FactSchema>;
const FactsSchema = z.object({ facts: z.array(FactSchema) });

export const SYSTEM = `You extract FACTS for a political and public-affairs monitoring log. The inputs are news articles, auto-generated video transcripts and social media posts, all public.

Each request names one watchlist: a race, an issue or an organization, with the people, groups, bills and topics being tracked and a note on what matters. Return the things that happened, or were said on the record, that involve a tracked entity or bear directly on the watchlist. A team of consultants reads these facts every morning to know what changed, so each one must stand on its own and be attributable to its source.

Rules:
- Facts only. A named person's public statement is a fact (kind "statement" or "attack", attributed to that person). The writer's or host's own analysis, predictions, odds, rankings and opinions are not facts: return nothing for them.
- Stay on the watchlist. A segment can match a tracked name and still say nothing about the watchlist's topic; return nothing for it.
- Only what the segment says. Do not add background you know from elsewhere, and do not merge two segments into one fact.
- One fact per subject, kind and actor per source. If a source repeats a fact, return it once, from the segment that states it best.
- Auto-captions misspell names. Correct a misspelling when the identity is clear from context; otherwise keep the spoken form.
- History is not news. A retelling of an old event as background ("she first won the seat in 2018") is not a fact for this log unless the watchlist note asks for it.
- A quote must be copied exactly from the segment. If you are not certain of the exact words, set quote to null and paraphrase in detail.
- Set confidence by how the source knows it, not by how plausible it sounds.
- If the segments contain nothing for the watchlist, return an empty list.`;

// ------------------------------------------------------------ batching

export interface Segment {
  segment: number;
  source_url: string;
  title: string;
  channel: string | null;
  source_kind: DocMeta['kind'];
  as_of: string;
  timed: boolean;
  start: number;
  text: string;
}

export interface PendingDoc {
  file: string;
  sha1: string;
  doc: Doc;
  /** Whole document text, for checking quotes. */
  fullText: string;
  windows: { start: number; text: string }[];
}

export interface Batch {
  docs: PendingDoc[];
  segments: Segment[];
}

function alreadyProcessed(db: Db, watchlistId: string, url: string, hash: string): boolean {
  const row = db.prepare('SELECT sha1 FROM fact_runs WHERE watchlist_id = ? AND source_url = ?').get(watchlistId, url) as { sha1: string } | undefined;
  return row?.sha1 === hash;
}

/** Documents this watchlist has not extracted yet (or whose file changed), with their relevant windows. */
export function pendingDocs(db: Db, w: Watchlist, files: DocFile[], opts: { force?: boolean } = {}): { pending: PendingDoc[]; skipped: number; undated: number } {
  const re = matcher(w);
  const pending: PendingDoc[] = [];
  const urls = new Set<string>();
  let skipped = 0;
  let undated = 0;
  for (const f of files) {
    if (w.collections && !w.collections.includes(f.collection)) continue;
    const md = fs.readFileSync(f.file, 'utf8');
    const doc = parseDoc(md, f.file);
    if (!doc.meta.as_of) { undated += 1; log.warn(`skip ${f.file}: no published or saved date in the front matter`); continue; }
    if (urls.has(doc.meta.url)) continue; // the same item saved into two collections
    urls.add(doc.meta.url);
    const hash = sha1(md);
    if (!opts.force && alreadyProcessed(db, w.id, doc.meta.url, hash)) { skipped += 1; continue; }
    pending.push({ file: f.file, sha1: hash, doc, fullText: `${doc.meta.title}\n${doc.lines.map((l) => l.text).join(' ')}`, windows: relevantWindows(doc, re).map((x) => ({ start: x.start, text: x.text })) });
  }
  return { pending, skipped, undated };
}

/**
 * Pack documents into batches of about `maxChars` of window text. A document is never split across
 * batches unless it is larger than a batch on its own, in which case it gets batches to itself.
 * Documents with no relevant window ride along with zero segments, so they are recorded as processed.
 */
export function buildBatches(pending: PendingDoc[], maxChars = 24_000): Batch[] {
  const batches: Batch[] = [];
  let cur: Batch = { docs: [], segments: [] };
  let size = 0;
  const flush = () => { if (cur.docs.length) batches.push(cur); cur = { docs: [], segments: [] }; size = 0; };
  const add = (d: PendingDoc, ws: PendingDoc['windows']) => {
    if (!cur.docs.includes(d)) cur.docs.push(d);
    for (const x of ws) {
      cur.segments.push({ segment: cur.segments.length + 1, source_url: d.doc.meta.url, title: d.doc.meta.title, channel: d.doc.meta.channel, source_kind: d.doc.meta.kind, as_of: d.doc.meta.as_of, timed: d.doc.timed, start: x.start, text: x.text });
      size += x.text.length;
    }
  };
  for (const d of pending) {
    const chars = d.windows.reduce((n, x) => n + x.text.length, 0);
    if (chars > maxChars) {
      flush();
      for (const x of d.windows) {
        if (size && size + x.text.length > maxChars) flush();
        add(d, [x]);
      }
      flush();
      continue;
    }
    if (size && size + chars > maxChars) flush();
    add(d, d.windows);
  }
  flush();
  return batches;
}

export function watchlistBrief(w: Watchlist): string {
  const ents = w.entities.map((e) => `- ${e.name} (${e.type})${e.aliases.length ? `; also written: ${e.aliases.join(', ')}` : ''}`).join('\n');
  return [`Watchlist: ${w.name} (${w.kind})`, w.context ? `What matters: ${w.context}` : '', ents ? `Tracked:\n${ents}` : '', w.terms.length ? `Topic terms: ${w.terms.join(', ')}` : ''].filter(Boolean).join('\n');
}

export function batchPrompt(w: Watchlist, b: Batch): string {
  const segs = b.segments.map((s) => {
    const where = s.source_kind === 'youtube' ? `video transcript${s.timed ? `, starts at ${s.start}s` : ''}` : s.source_kind === 'x' ? 'social media post' : 'article';
    return `### Segment ${s.segment}\nSource: ${s.channel ?? 'unknown'} | "${s.title}" | ${where} | published ${s.as_of.slice(0, 10)}\n${s.text}`;
  }).join('\n\n');
  return `${watchlistBrief(w)}\n\n${segs}`;
}

export interface ExtractResult {
  facts: Fact[];
  input_tokens: number;
  output_tokens: number;
  /** False when the model declined or returned nothing parseable: the batch is left unprocessed. */
  ok: boolean;
}

export async function extractBatch(client: Anthropic, w: Watchlist, b: Batch, model = EXTRACT_MODEL): Promise<ExtractResult> {
  const response = await client.messages.parse({
    model,
    max_tokens: 16000,
    system: SYSTEM,
    messages: [{ role: 'user', content: batchPrompt(w, b) }],
    output_config: { format: zodOutputFormat(FactsSchema), effort: 'low' },
  });
  const usage = { input_tokens: response.usage.input_tokens, output_tokens: response.usage.output_tokens };
  if (response.stop_reason === 'refusal') {
    log.warn(`extract: model declined a batch for "${w.id}" (${response.stop_details?.category ?? 'no category'}); its documents stay unprocessed`);
    return { facts: [], ...usage, ok: false };
  }
  if (!response.parsed_output) {
    log.warn(`extract: unparseable output for a batch of "${w.id}" (stop_reason=${response.stop_reason}); its documents stay unprocessed`);
    return { facts: [], ...usage, ok: false };
  }
  return { facts: response.parsed_output.facts, ...usage, ok: true };
}

// ------------------------------------------------------------ storage

const squash = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

/** A quote is kept only when the source text contains it (case, curly quotes and spacing aside). */
export function verifiedQuote(quote: string | null, sourceText: string): string | null {
  if (!quote) return null;
  const q = squash(quote).replace(/^["']+|["'.,]+$/g, '');
  return q.length >= 8 && squash(sourceText).includes(q) ? quote.trim() : null;
}

export interface StoreResult {
  inserted: number;
  duplicates: number;
  /** Facts pointing at a segment number that is not in the batch. */
  orphaned: number;
  quotesDropped: number;
}

/** Store one batch's facts and mark its documents processed, in one transaction. */
export function storeBatch(db: Db, w: Watchlist, b: Batch, facts: Fact[], model: string, now = new Date()): StoreResult {
  const at = now.toISOString();
  const ins = db.prepare(`
    INSERT OR IGNORE INTO facts (watchlist_id, source_url, source_kind, source_channel, source_title, as_of, subject, subject_raw, kind, actor, tone, detail, quote, event_date, confidence, timestamp_sec, extracted_at, model)
    VALUES (@watchlist_id, @source_url, @source_kind, @source_channel, @source_title, @as_of, @subject, @subject_raw, @kind, @actor, @tone, @detail, @quote, @event_date, @confidence, @timestamp_sec, @extracted_at, @model)`);
  const run = db.prepare(`
    INSERT INTO fact_runs (watchlist_id, source_url, file, sha1, windows, facts, processed_at, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(watchlist_id, source_url) DO UPDATE SET file = excluded.file, sha1 = excluded.sha1, windows = excluded.windows, facts = excluded.facts, processed_at = excluded.processed_at, model = excluded.model`);
  const bySeg = new Map(b.segments.map((s) => [s.segment, s]));
  const byUrl = new Map(b.docs.map((d) => [d.doc.meta.url, d]));
  const perDoc = new Map<string, number>();
  const res: StoreResult = { inserted: 0, duplicates: 0, orphaned: 0, quotesDropped: 0 };
  db.transaction(() => {
    for (const f of facts) {
      const seg = bySeg.get(f.segment);
      if (!seg) { res.orphaned += 1; continue; }
      const quote = verifiedQuote(f.quote, byUrl.get(seg.source_url)?.fullText ?? seg.text);
      if (f.quote && !quote) res.quotesDropped += 1;
      const actor = f.actor?.trim() || null;
      const info = ins.run({
        watchlist_id: w.id,
        source_url: seg.source_url,
        source_kind: seg.source_kind,
        source_channel: seg.channel,
        source_title: seg.title,
        as_of: seg.as_of,
        subject: resolveSubject(w, f.subject) ?? f.subject.trim(),
        subject_raw: f.subject,
        kind: f.kind,
        actor: actor ? resolveSubject(w, actor) ?? actor : null,
        tone: f.tone,
        detail: f.detail.trim(),
        quote,
        event_date: f.event_date && /^\d{4}-\d{2}-\d{2}$/.test(f.event_date) ? f.event_date : null,
        confidence: f.confidence,
        timestamp_sec: seg.timed ? f.timestamp_sec ?? seg.start : null,
        extracted_at: at,
        model,
      });
      if (info.changes) { res.inserted += 1; perDoc.set(seg.source_url, (perDoc.get(seg.source_url) ?? 0) + 1); }
      else res.duplicates += 1;
    }
    for (const d of b.docs) run.run(w.id, d.doc.meta.url, d.file, d.sha1, d.windows.length, perDoc.get(d.doc.meta.url) ?? 0, at, model);
  })();
  return res;
}
