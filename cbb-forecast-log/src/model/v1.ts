/**
 * Model v1-blend (win probability) and v2-anchor (the Vegas line, moved by v1). Coefficients in config/model-v1.json,
 * written by `npm run fit`. Changing them after rows exist is a new model_version (hard rule).
 *
 * v1-blend = mean of two leak-free sources, each a no-intercept logistic regression (mirror markets sum to 1):
 *   elo: sigmoid(b * (elo_yes - elo_opp) + c * h)   pre-game Elo on every CBBD game row; fit on past seasons
 *   net: sigmoid(b * (net_yes - net_opp) + c * h)   CBBD's daily point-in-time adjusted net rating; Tier 2 has it for
 *                                                   the current season only, so it is fit on this season's games so far
 *   h = +1 yes team at home, -1 away, 0 neutral site. Clamped to [0.02, 0.98].
 * v2-anchor = sigmoid(a * logit(vegas) + b * logit(v1)); no line: v1. a and b fit on past seasons with the Elo source
 *   standing in for v1 (leak-free; as cfb's v3-anchor).
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ROOT } from '../paths';
import { clamp, logit, sigmoid, spreadToHomeProb } from './math';

export const MODEL_FILE = path.join(ROOT, 'config', 'model-v1.json');

const Pair = z.object({ b_diff: z.number(), b_home: z.number(), n: z.number().int(), seasons: z.string(), log_loss: z.number() });
export const ModelSchema = z.object({
  model_version: z.literal('v1-blend'),
  anchor_version: z.literal('v2-anchor'),
  fitted_at: z.string(),
  clamp: z.tuple([z.number(), z.number()]),
  elo: Pair,
  net: Pair,
  vegas_sd: z.number(),
  anchor: z.object({ a_vegas: z.number(), b_model: z.number(), n: z.number().int(), seasons: z.string() }),
  backtest: z.record(z.string(), z.unknown()).optional(),
});
export type Model = z.infer<typeof ModelSchema>;

export function loadModel(file = MODEL_FILE): Model {
  if (!fs.existsSync(file)) throw new Error('config/model-v1.json does not exist; run `npm run fit` first');
  return ModelSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export interface Inputs {
  /** +1 yes team at home, -1 away, 0 neutral. */
  h: number;
  elo: [number, number] | null; // [yes, opponent]
  net: [number, number] | null;
}

export function predictV1(m: Model, x: Inputs): { prob: number; elo: number | null; net: number | null } | null {
  const pElo = x.elo ? sigmoid(m.elo.b_diff * (x.elo[0] - x.elo[1]) + m.elo.b_home * x.h) : null;
  const pNet = x.net ? sigmoid(m.net.b_diff * (x.net[0] - x.net[1]) + m.net.b_home * x.h) : null;
  const ps = [pElo, pNet].filter((p): p is number => p !== null);
  if (ps.length === 0) return null;
  return { prob: clamp(ps.reduce((a, b) => a + b, 0) / ps.length, m.clamp[0], m.clamp[1]), elo: pElo, net: pNet };
}

/** P(yes team wins) from the home-perspective spread. */
export function vegasProb(m: Model, homeSpread: number, yesIsHome: boolean): number {
  const ph = spreadToHomeProb(homeSpread, m.vegas_sd);
  return yesIsHome ? ph : 1 - ph;
}

export function predictAnchor(m: Model, p1: number, pVegas: number | null): number {
  if (pVegas === null) return p1;
  const v = clamp(pVegas, 0.005, 0.995);
  return clamp(sigmoid(m.anchor.a_vegas * logit(v) + m.anchor.b_model * logit(p1)), m.clamp[0], m.clamp[1]);
}

/** +1 / -1 / 0 for the yes team. */
export const homeIndicator = (yesTeam: string, homeTeam: string, neutral: boolean) => (neutral ? 0 : yesTeam === homeTeam ? 1 : -1);
