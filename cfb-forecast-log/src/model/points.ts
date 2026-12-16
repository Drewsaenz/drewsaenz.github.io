/**
 * Two-way opponent-adjusted scoring model. No market variables in the fit.
 * Each game supplies two equations: offense + opponent allowance + venue.
 * Basketball estimates points per possession and tempo separately. Football
 * fits points per game because the schedule feed does not supply drive counts.
 */
import { normalCdf } from '../util/math';

export type Sport = 'cfb' | 'cbb';
export interface Final {
  game_id: number;
  home_team: string;
  away_team: string;
  home_points: number;
  away_points: number;
  neutral_site: number;
  start: string;
  possessions?: number | null;
}
export interface Matchup {
  game_id: number;
  home_team: string;
  away_team: string;
  neutral_site: number;
}

const mean = (a: number[]) => a.reduce((sum,x) => sum+x,0) / a.length;
/** `trial` is for `npm run points:backtest` only: the snapshot and the export always use the defaults. */
export function fitPoints(sport: Sport, finals: Final[], cutoff: string, trial: { prior?: number; home?: number } = {}) {
  const basketball = sport === 'cbb';
  const unit = (g: Final) => basketball ? g.possessions! : 1;
  const past = finals.filter(g => Date.parse(g.start) < Date.parse(cutoff) &&
    g.home_points != null && g.away_points != null && (!basketball || (unit(g) > 35 && unit(g) < 140)));
  const baseline = past.length ? mean(past.map(g => (g.home_points+g.away_points)/(2*unit(g)))) : 0;
  const tempo = past.length ? mean(past.map(unit)) : 1;
  // Home advantage is a fixed starting assumption, split equally between teams.
  const venue = (g: Matchup) => g.neutral_site ? 0 : (trial.home ?? (basketball ? 3 : 2.5)) / 2;
  const teams = new Map<string,{attack:number; allowance:number; pace:number; n:number}>();
  const empty = () => ({attack:0, allowance:0, pace:0, n:0});
  const rows = past.flatMap(g => {
    const obs = (name:string, opponent:string, points:number) => {
      const t = teams.get(name) ?? empty();
      t.n++;
      t.pace += unit(g) - tempo;
      teams.set(name,t);
      return {name, opponent, y:points/unit(g)-baseline};
    };
    return [obs(g.home_team,g.away_team,g.home_points-venue(g)), obs(g.away_team,g.home_team,g.away_points+venue(g))];
  });
  // Alternating ridge least squares, shrinking small samples toward league average.
  const prior = trial.prior ?? (basketball ? 5 : 3);
  for (let pass=0; pass<16; pass++) {
    for (const t of teams.values()) t.attack = 0;
    for (const r of rows) {
      const t = teams.get(r.name)!;
      t.attack += (r.y - teams.get(r.opponent)!.allowance)/(t.n+prior);
    }
    for (const t of teams.values()) t.allowance = 0;
    for (const r of rows) {
      const t = teams.get(r.opponent)!;
      t.allowance += (r.y - teams.get(r.name)!.attack)/(t.n+prior);
    }
  }
  return (g: Matchup) => {
    const h = teams.get(g.home_team), a = teams.get(g.away_team);
    if (!h || !a || Math.min(h.n,a.n)<3 || past.some(r => r.game_id === g.game_id)) return null;
    const pace = tempo + h.pace/(h.n+prior) + a.pace/(a.n+prior);
    const home = Math.max(0,pace*(baseline+h.attack+a.allowance)+venue(g));
    const away = Math.max(0,pace*(baseline+a.attack+h.allowance)-venue(g));
    return {home, away, total:home+away, margin:home-away, pace:basketball?pace:null,
      inputs:{home:h,away:a,tempo,baseline,prior,venue:venue(g),games:past.length,cutoff}};
  };
}
export type Points = NonNullable<ReturnType<ReturnType<typeof fitPoints>>>;

// Normal approximation to integer scores. A whole-number line reserves mass for a push.
export function above(expected: number, line: number, sd: number) {
  const over = normalCdf((expected - Math.floor(line) - 0.5)/sd);
  const under = normalCdf((Math.ceil(line) - 0.5 - expected)/sd);
  return {over,under,push:Math.max(0,1-over-under)};
}

/** The model's own rms error in the walk-forward backtest (2026-12-16): wider than the closing line's 13.5 and 10.95. */
export const POINTS_SD = { cfb: { margin: 16.1, total: 16.4 }, cbb: { margin: 11.75, total: 17 } };

export function probabilities(sport: Sport, p: Points, spread: number|null, total: number|null) {
  const {margin:marginSd, total:totalSd} = POINTS_SD[sport];
  return {homeWin:normalCdf(p.margin/marginSd),
    homeCover:spread == null ? null : above(p.margin,-spread,marginSd),
    total:total == null ? null : above(p.total,total,totalSd)};
}
