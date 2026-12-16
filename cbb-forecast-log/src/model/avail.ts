/**
 * Availability layer for v3-avail and v4-anchor-avail (DESIGN-avail.md, config/model-avail.json).
 *
 * regulars(team, t):  from the team's last 5 box scores before t (this season): a player who played in 3+ of them
 *                      averaging 15+ minutes. share = his minutes per game x 5 / team minutes per game (40 mpg = 1).
 *                      A player who missed 3 of the last 5 is no longer a regular, so a long absence costs nothing
 *                      (the ratings and the line have absorbed it).
 * statuses(team, t):   news_facts layered like the football audit: an official report since the previous game is the
 *                      whole truth up to its time; otherwise each outlet's latest word counts once (the more severe on
 *                      a tie), and a status needs 2 outlets (a trusted outlet alone counts as 2) and more than half of
 *                      the outlets that spoke. Recaps never count; news within 3 h after the previous tip is about that
 *                      game; a fact is dropped once the player has played a game after it.
 * lost(team, t):       sum over regulars of share x status weight (points per full share are applied by the model).
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Db } from '../db';
import { ROOT } from '../paths';
import { clamp, logit, sigmoid } from './math';
import type { Model } from './v1';

export const AVAIL_FILE = path.join(ROOT, 'config', 'model-avail.json');
export const AvailSchema = z.object({
  v3_version: z.literal('v3-avail'),
  v4_version: z.literal('v4-anchor-avail'),
  beta_v3: z.number(),
  beta_v4: z.number(),
  status_weights: z.record(z.string(), z.number()),
  team_cap: z.number(),
  regular: z.object({ last_games: z.number().int(), min_played: z.number().int(), min_mpg: z.number(), min_prior_games: z.number().int() }),
  sources: z.object({ min_confidence: z.number(), lookback_days: z.number(), game_hours: z.number(), trusted_alone: z.array(z.string()), official_model: z.string() }),
  v4_pregame_fade: z.number(),
});
export type Avail = z.infer<typeof AvailSchema>;
export const loadAvail = (file = AVAIL_FILE): Avail => AvailSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));

/** Severity order, most severe first; statuses not listed (unknown) are ignored. */
export const SEVERITY = ['out', 'doubtful', 'questionable', 'limited', 'probable', 'available', 'returning'] as const;
const sev = (s: string) => {
  const i = (SEVERITY as readonly string[]).indexOf(s === 'returning' ? 'available' : s);
  return i < 0 ? null : i;
};

export interface Regular {
  athlete_id: number;
  name: string;
  mpg: number;
  share: number;
  played_last: boolean; // played in the team's most recent game
  last_played: string | null; // tip time of the last game he played (any game this season before t)
}

export interface TeamBox {
  game_id: number;
  start_utc: string;
  players: Map<number, { name: string; minutes: number }>;
}

/** The team's box scores this season before t, oldest first. */
export function teamBoxes(db: Db, season: number, teamId: number, atIso: string): TeamBox[] {
  const rows = db
    .prepare(`SELECT g.game_id, g.start_utc, p.athlete_id, p.name, COALESCE(p.minutes, 0) AS minutes
      FROM game_player_stats p JOIN games g ON g.game_id = p.game_id
      WHERE p.team_id = ? AND g.season = ? AND g.start_utc < ? ORDER BY g.start_utc`)
    .all(teamId, season, atIso) as { game_id: number; start_utc: string; athlete_id: number; name: string; minutes: number }[];
  const out = new Map<number, TeamBox>();
  for (const r of rows) {
    const b = out.get(r.game_id) ?? { game_id: r.game_id, start_utc: r.start_utc, players: new Map() };
    b.players.set(r.athlete_id, { name: r.name, minutes: r.minutes });
    out.set(r.game_id, b);
  }
  return [...out.values()];
}

export function regulars(boxes: TeamBox[], cfg: Avail['regular']): Regular[] | null {
  const recent = boxes.slice(-cfg.last_games);
  if (recent.length < cfg.min_prior_games) return null;
  const teamMin = recent.reduce((a, b) => a + [...b.players.values()].reduce((x, p) => x + p.minutes, 0), 0) / recent.length;
  if (teamMin <= 0) return null;
  const ids = new Set(recent.flatMap((b) => [...b.players.keys()]));
  const out: Regular[] = [];
  for (const id of ids) {
    const played = recent.map((b) => b.players.get(id)).filter((p): p is { name: string; minutes: number } => !!p && p.minutes > 0);
    if (played.length < cfg.min_played) continue;
    const mpg = played.reduce((a, p) => a + p.minutes, 0) / played.length;
    if (mpg < cfg.min_mpg) continue;
    const lastPlayed = [...boxes].reverse().find((b) => (b.players.get(id)?.minutes ?? 0) > 0);
    out.push({ athlete_id: id, name: played[played.length - 1].name, mpg, share: (mpg * 5) / teamMin, played_last: (recent[recent.length - 1].players.get(id)?.minutes ?? 0) > 0, last_played: lastPlayed?.start_utc ?? null });
  }
  return out.sort((a, b) => b.share - a.share);
}

export interface FactRow {
  id: number;
  athlete_id: number;
  player: string;
  status: string;
  scope: string | null;
  game_ref: string | null;
  confidence: number | null;
  as_of: string;
  source_channel: string | null;
  source_url: string;
  model: string;
}

export interface PlayerStatus {
  athlete_id: number;
  status: string;
  basis: 'official' | 'outlets';
  outlets: string[];
}

const outletOf = (f: FactRow) => f.source_channel ?? (() => { try { return new URL(f.source_url).host; } catch { return f.source_url; } })();

/** Layer one team's facts (already limited to facts known at t) into one status per player. Pure. */
export function layerStatuses(facts: FactRow[], opts: { prevTip: string | null; atIso: string; cfg: Avail['sources']; lastPlayed: Map<number, string | null> }): Map<number, PlayerStatus> {
  const { prevTip, atIso, cfg } = opts;
  const lookback = new Date(Date.parse(atIso) - cfg.lookback_days * 86_400_000).toISOString();
  const recapUntil = prevTip ? new Date(Date.parse(prevTip) + cfg.game_hours * 3_600_000).toISOString() : null;
  const usable = facts.filter((f) => {
    if (f.as_of > atIso || f.game_ref === 'previous' || sev(f.status) === null) return false;
    if ((f.confidence ?? 0) < cfg.min_confidence) return false;
    // Dropped once he has played a game after the statement.
    const lp = opts.lastPlayed.get(f.athlete_id);
    if (lp && lp > f.as_of) return false;
    const seasonLong = f.scope === 'season' || f.game_ref === 'season';
    if (seasonLong) return true;
    if (f.as_of < lookback) return false;
    if (prevTip && f.as_of < prevTip) return false;
    if (prevTip && recapUntil && f.as_of >= prevTip && f.as_of < recapUntil) return false;
    return true;
  });
  const out = new Map<number, PlayerStatus>();

  // Official report since the previous game: whole truth up to its time.
  const official = usable.filter((f) => f.model === cfg.official_model && (!prevTip || f.as_of >= prevTip));
  const reportAt = official.reduce<string | null>((a, f) => (a === null || f.as_of > a ? f.as_of : a), null);
  if (reportAt) for (const f of official.filter((x) => x.as_of === reportAt)) out.set(f.athlete_id, { athlete_id: f.athlete_id, status: f.status, basis: 'official', outlets: ['official report'] });

  // Outlets: each outlet's latest word per player (more severe on a tie), after the report if there is one.
  const news = usable.filter((f) => f.model !== cfg.official_model && (!reportAt || f.as_of > reportAt));
  const latest = new Map<string, FactRow>();
  for (const f of news) {
    const key = `${f.athlete_id}|${outletOf(f)}`;
    const cur = latest.get(key);
    if (!cur || f.as_of > cur.as_of || (f.as_of === cur.as_of && sev(f.status)! < sev(cur.status)!)) latest.set(key, f);
  }
  const byPlayer = new Map<number, FactRow[]>();
  for (const f of latest.values()) byPlayer.set(f.athlete_id, [...(byPlayer.get(f.athlete_id) ?? []), f]);
  for (const [id, fs] of byPlayer) {
    const w = (f: FactRow) => (cfg.trusted_alone.includes(outletOf(f)) ? 2 : 1);
    const total = fs.reduce((a, f) => a + w(f), 0);
    // Most severe status that 2+ votes and more than half of the votes support ("at least this severe").
    let pick: string | null = null;
    for (const s of SEVERITY.slice(0, 6)) {
      const support = fs.filter((f) => sev(f.status)! <= sev(s)!).reduce((a, f) => a + w(f), 0);
      if (support >= 2 && support * 2 > total) {
        pick = s;
        break;
      }
    }
    if (!pick) continue;
    const prev = out.get(id);
    // An official Out holds; later corroborated news can raise a status or lower a Questionable.
    if (prev && prev.status === 'out' && sev(pick)! > sev('out')!) continue;
    out.set(id, { athlete_id: id, status: pick, basis: 'outlets', outlets: fs.filter((f) => sev(f.status)! <= sev(pick!)!).map(outletOf) });
  }
  return out;
}

export interface TeamAvail {
  team_id: number;
  lost: number; // full-share-weighted, capped: lost players x share x status weight (multiply by beta for points)
  fresh: number; // same, only players who played the team's most recent game (news the line may not have priced)
  items: { name: string; status: string; share: number; weight: number; fresh: boolean; basis: string; outlets: string[] }[];
  regulars: number | null; // null when the team has too few box scores
}

export function teamAvail(db: Db, cfg: Avail, season: number, teamId: number, atIso: string): TeamAvail {
  const boxes = teamBoxes(db, season, teamId, atIso);
  const regs = regulars(boxes, cfg.regular);
  const empty: TeamAvail = { team_id: teamId, lost: 0, fresh: 0, items: [], regulars: regs ? regs.length : null };
  if (!regs || regs.length === 0) return empty;
  const prevTip = (db.prepare(`SELECT MAX(start_utc) FROM games WHERE season = ? AND (home_team_id = ? OR away_team_id = ?) AND start_utc < ? AND status <> 'cancelled'`).pluck().get(season, teamId, teamId, atIso) as string | null) ?? null;
  const facts = db
    .prepare(`SELECT id, athlete_id, player, status, scope, game_ref, confidence, as_of, source_channel, source_url, model FROM news_facts
      WHERE team_id = ? AND athlete_id IS NOT NULL AND as_of <= ? AND extracted_at <= ? AND as_of >= ?`)
    .all(teamId, atIso, atIso, `${season - 1}-07-01`) as FactRow[];
  const lastPlayed = new Map(regs.map((r) => [r.athlete_id, r.last_played]));
  // Facts about non-regulars still need lastPlayed so stale ones drop out of any listing.
  const statuses = layerStatuses(facts, { prevTip, atIso, cfg: cfg.sources, lastPlayed });
  const items: TeamAvail['items'] = [];
  let lost = 0;
  let fresh = 0;
  for (const r of regs) {
    const s = statuses.get(r.athlete_id);
    if (!s) continue;
    const w = cfg.status_weights[s.status] ?? 0;
    if (w === 0) continue;
    items.push({ name: r.name, status: s.status, share: r.share, weight: w, fresh: r.played_last, basis: s.basis, outlets: s.outlets });
    lost += r.share * w;
    if (r.played_last) fresh += r.share * w;
  }
  return { ...empty, lost, fresh, items };
}

/** Points-to-logit at pick'em for the fitted Vegas sd: 4 * phi(0) / sd. */
export const pointsToLogit = (m: Model) => (4 * (1 / Math.sqrt(2 * Math.PI))) / m.vegas_sd;

/** Points of edge for the yes team: what the opponent lost minus what the yes team lost, capped per team. */
export function edgePoints(beta: number, cap: number, yesLost: number, oppLost: number): number {
  return Math.min(cap, beta * oppLost) - Math.min(cap, beta * yesLost);
}

export function predictV3(m: Model, a: Avail, p1: number, yes: TeamAvail, opp: TeamAvail): number {
  return clamp(sigmoid(logit(p1) + pointsToLogit(m) * edgePoints(a.beta_v3, a.team_cap, yes.lost, opp.lost)), m.clamp[0], m.clamp[1]);
}

/** v2-anchor plus fresh news at the size left after the line; no line: v3. */
export function predictV4(m: Model, a: Avail, p1: number, pVegas: number | null, yes: TeamAvail, opp: TeamAvail, kind: string): number {
  if (pVegas === null) return predictV3(m, a, p1, yes, opp);
  const fade = kind === 'pregame' ? a.v4_pregame_fade : 1;
  const z = m.anchor.a_vegas * logit(clamp(pVegas, 0.005, 0.995)) + m.anchor.b_model * logit(p1) + pointsToLogit(m) * fade * edgePoints(a.beta_v4, a.team_cap, yes.fresh, opp.fresh);
  return clamp(sigmoid(z), m.clamp[0], m.clamp[1]);
}

/** How the stored upcoming-game facts held up: for each fact, did the player play the team's next game after it? */
export function gradeFacts(db: Db, since = '0000'): { channel: string; status: string; n: number; played: number }[] {
  const facts = db
    .prepare(`SELECT f.id, f.team_id, f.athlete_id, f.status, f.as_of, COALESCE(f.source_channel, '?') AS channel FROM news_facts f
      WHERE f.athlete_id IS NOT NULL AND f.team_id IS NOT NULL AND f.game_ref = 'upcoming' AND f.as_of >= ?`)
    .all(since) as { id: number; team_id: number; athlete_id: number; status: string; as_of: string; channel: string }[];
  const next = db.prepare(`SELECT g.game_id FROM games g WHERE (g.home_team_id = ? OR g.away_team_id = ?) AND g.start_utc > ? AND g.status = 'final'
    AND EXISTS (SELECT 1 FROM game_player_stats p WHERE p.game_id = g.game_id AND p.team_id = ?) ORDER BY g.start_utc LIMIT 1`);
  const mins = db.prepare('SELECT COALESCE(minutes, 0) FROM game_player_stats WHERE game_id = ? AND team_id = ? AND athlete_id = ?').pluck();
  const acc = new Map<string, { channel: string; status: string; n: number; played: number }>();
  for (const f of facts) {
    const g = next.get(f.team_id, f.team_id, f.as_of, f.team_id) as { game_id: number } | undefined;
    if (!g) continue;
    const m = (mins.get(g.game_id, f.team_id, f.athlete_id) as number | undefined) ?? 0;
    const k = `${f.channel}|${f.status}`;
    const a = acc.get(k) ?? { channel: f.channel, status: f.status, n: 0, played: 0 };
    a.n++;
    if (m > 0) a.played++;
    acc.set(k, a);
  }
  return [...acc.values()].sort((a, b) => a.channel.localeCompare(b.channel) || (sev(a.status) ?? 9) - (sev(b.status) ?? 9));
}
