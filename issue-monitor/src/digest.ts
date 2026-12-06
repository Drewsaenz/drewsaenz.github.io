/**
 * The digest: what the log holds for one watchlist over a period, grouped by subject, each fact with
 * its source. "Outlets" counts distinct source channels reporting the same subject and kind in the
 * period: a rough corroboration signal, not proof that the outlets are reporting the same thing.
 */
import type { Watchlist } from './config';
import type { Db } from './db';

export interface FactRow {
  id: number;
  source_url: string;
  source_kind: string;
  source_channel: string | null;
  source_title: string | null;
  as_of: string;
  subject: string;
  kind: string;
  actor: string | null;
  tone: string | null;
  detail: string;
  quote: string | null;
  event_date: string | null;
  confidence: number;
  timestamp_sec: number | null;
}

export function factsSince(db: Db, watchlistId: string, sinceIso: string, untilIso: string): FactRow[] {
  return db.prepare(`
    SELECT f.* FROM facts f LEFT JOIN fact_voids v ON v.fact_id = f.id
    WHERE f.watchlist_id = ? AND f.as_of >= ? AND f.as_of <= ? AND v.fact_id IS NULL
    ORDER BY f.as_of DESC, f.id DESC`).all(watchlistId, sinceIso, untilIso) as FactRow[];
}

/** "36h", "7d" or a number of hours -> milliseconds. */
export function parseSpan(s: string): number {
  const m = s.trim().match(/^(\d+(?:\.\d+)?)\s*([hd]?)$/i);
  if (!m) throw new Error(`cannot read "${s}" as a period; use e.g. 24h or 7d`);
  return Number(m[1]) * (m[2].toLowerCase() === 'd' ? 864e5 : 36e5);
}

const SPECULATION = 0.5;

function link(f: FactRow): string {
  const url = f.source_kind === 'youtube' && f.timestamp_sec ? `${f.source_url}${f.source_url.includes('?') ? '&' : '?'}t=${f.timestamp_sec}s` : f.source_url;
  return `[${f.source_channel ?? f.source_kind}](${url})`;
}

function line(f: FactRow, outlets: number): string {
  const who = f.actor ? ` (${f.actor}${f.tone && f.tone !== 'neutral' ? `, ${f.tone}` : ''})` : '';
  const quote = f.quote ? ` "${f.quote.replace(/^["“]|["”]$/g, '')}"` : '';
  const when = f.event_date && f.event_date !== f.as_of.slice(0, 10) ? ` Date: ${f.event_date}.` : '';
  const tag = outlets > 1 ? ` · ${outlets} outlets` : '';
  return `- **${f.kind}**${who}: ${f.detail}${quote}${when} — ${link(f)}, ${f.as_of.slice(0, 10)}${tag}`;
}

export function renderDigest(w: Watchlist, facts: FactRow[], sinceIso: string, untilIso: string): string {
  const outlets = new Map<string, Set<string>>();
  for (const f of facts) {
    const k = `${f.subject}\u0000${f.kind}`;
    if (!outlets.has(k)) outlets.set(k, new Set());
    outlets.get(k)!.add(f.source_channel ?? f.source_url);
  }
  const count = (f: FactRow) => outlets.get(`${f.subject}\u0000${f.kind}`)!.size;
  const solid = facts.filter((f) => f.confidence >= SPECULATION);
  const soft = facts.filter((f) => f.confidence < SPECULATION);
  const sources = new Set(facts.map((f) => f.source_url)).size;
  const out: string[] = [`# ${w.name}`, '', `${sinceIso.slice(0, 16).replace('T', ' ')} to ${untilIso.slice(0, 16).replace('T', ' ')} UTC · ${facts.length} fact${facts.length === 1 ? '' : 's'} from ${sources} source${sources === 1 ? '' : 's'}`, ''];
  if (facts.length === 0) { out.push('Nothing logged for this period.', ''); return out.join('\n'); }

  const section = (rows: FactRow[]) => {
    const bySubject = new Map<string, FactRow[]>();
    for (const f of rows) bySubject.set(f.subject, [...(bySubject.get(f.subject) ?? []), f]);
    // Tracked entities first, in watchlist order; then everything else by volume.
    const order = new Map(w.entities.map((e, i) => [e.name, i]));
    const subjects = [...bySubject.keys()].sort((a, b) => (order.get(a) ?? 1e6) - (order.get(b) ?? 1e6) || bySubject.get(b)!.length - bySubject.get(a)!.length || a.localeCompare(b));
    for (const s of subjects) {
      out.push(`## ${s}`, '');
      for (const f of bySubject.get(s)!.sort((a, b) => b.confidence - a.confidence || b.as_of.localeCompare(a.as_of))) out.push(line(f, count(f)));
      out.push('');
    }
  };
  section(solid);
  if (soft.length) {
    out.push('---', '', '# Unconfirmed', '', 'Rumor, speculation or unnamed claims. Listed so nothing is missed; not to be repeated as fact.', '');
    section(soft);
  }
  return out.join('\n');
}
