/** Small numeric helpers: sigmoid/logit, the normal CDF, and a no-intercept logistic regression by Newton's method. */

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
export const logit = (p: number) => Math.log(p / (1 - p));
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Abramowitz-Stegun 7.1.26, |error| < 1.5e-7. */
export function erf(x: number): number {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
export const normalCdf = (x: number, sd = 1) => 0.5 * (1 + erf(x / (sd * Math.SQRT2)));

/** P(home wins) from a home-perspective spread (negative = home favored), normal margins with this sd. */
export const spreadToHomeProb = (spread: number, sd: number) => normalCdf(-spread, sd);

export interface Sample {
  x: number[];
  y: 0 | 1;
  w?: number;
}

/**
 * Logistic regression with no intercept: P = sigmoid(sum b_i x_i). With features that flip sign when the two teams swap
 * (rating difference, a home indicator that is +1/-1/0), a game's two mirror markets always sum to 1.
 */
export function fitLogistic(samples: Sample[], opts: { ridge?: number; maxIter?: number } = {}): { b: number[]; n: number; logLoss: number } {
  const k = samples[0]?.x.length ?? 0;
  if (samples.length < 20 || k === 0) throw new Error(`fitLogistic: need at least 20 samples, got ${samples.length}`);
  const ridge = opts.ridge ?? 1e-6;
  let b = new Array(k).fill(0);
  for (let it = 0; it < (opts.maxIter ?? 100); it++) {
    const g = new Array(k).fill(0);
    const H = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => (i === j ? ridge : 0)));
    for (const s of samples) {
      const w = s.w ?? 1;
      const p = sigmoid(s.x.reduce((a, xi, i) => a + xi * b[i], 0));
      for (let i = 0; i < k; i++) {
        g[i] += w * (p - s.y) * s.x[i];
        for (let j = 0; j < k; j++) H[i][j] += w * p * (1 - p) * s.x[i] * s.x[j];
      }
    }
    for (let i = 0; i < k; i++) g[i] += ridge * b[i];
    const step = solve(H, g);
    b = b.map((v, i) => v - step[i]);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  let ll = 0;
  let wsum = 0;
  for (const s of samples) {
    const p = clamp(sigmoid(s.x.reduce((a, xi, i) => a + xi * b[i], 0)), 1e-12, 1 - 1e-12);
    ll -= (s.w ?? 1) * (s.y ? Math.log(p) : Math.log(1 - p));
    wsum += s.w ?? 1;
  }
  return { b, n: samples.length, logLoss: ll / wsum };
}

function solve(A: number[][], v: number[]): number[] {
  const n = v.length;
  const M = A.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-14) throw new Error('fitLogistic: singular Hessian');
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export const brier = (p: number, y: number) => (p - y) ** 2;
export const logLoss = (p: number, y: number) => -(y ? Math.log(clamp(p, 1e-12, 1)) : Math.log(clamp(1 - p, 1e-12, 1)));
