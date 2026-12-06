import type { Watchlist } from './config';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');

/** Every phrase that makes a passage relevant to the watchlist: entity names, aliases and terms. */
export function phrases(w: Watchlist): string[] {
  return [...new Set([...w.entities.flatMap((e) => [e.name, ...e.aliases]), ...w.terms].map((s) => s.trim()).filter(Boolean))];
}

/** Whole-word, case-insensitive match on any phrase. Lookarounds, not \b, so "H.B. 2" and "@handle" work. */
export function matcher(w: Watchlist): RegExp {
  const alts = phrases(w).sort((a, b) => b.length - a.length).map(esc);
  return new RegExp(`(?<![\\w@#])(?:${alts.join('|')})(?![\\w])`, 'i');
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The watchlist's name for an entity as the extractor wrote it, or null.
 * Exact name/alias first; then a partial ("Patrick" for "Dan Patrick") only when one entity fits.
 */
export function resolveSubject(w: Watchlist, raw: string): string | null {
  const n = norm(raw);
  if (!n) return null;
  for (const e of w.entities) if ([e.name, ...e.aliases].some((a) => norm(a) === n)) return e.name;
  const partial = w.entities.filter((e) => [e.name, ...e.aliases].some((a) => ` ${norm(a)} `.includes(` ${n} `) || ` ${n} `.includes(` ${norm(a)} `)));
  return partial.length === 1 ? partial[0].name : null;
}
