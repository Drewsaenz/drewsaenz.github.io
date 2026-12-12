# Box-score absence check behind DESIGN-avail.md, every stored season (needs numpy). python3 scripts/absence-check.py
import sqlite3, json, collections, numpy as np
db = sqlite3.connect('/Users/drews/Desktop/Home/drewsaenz.github.io/cbb-forecast-log/data/cbb.db')
games = db.execute("""SELECT game_id, start_utc, home_team_id, away_team_id, neutral_site, home_points, away_points, home_elo_start, away_elo_start, season
  FROM games WHERE status='final' AND home_points IS NOT NULL ORDER BY start_utc""").fetchall()
d1 = {r[0] for r in db.execute("SELECT team_id FROM teams")}
box = collections.defaultdict(dict)  # (game, team) -> {athlete: (min, gamescore)}
for g, t, a, m, raw in db.execute("SELECT game_id, team_id, athlete_id, minutes, raw FROM game_player_stats"):
    box[(g, t)][a] = (m or 0, json.loads(raw).get('gameScore') or 0)
line = {}
for g, prov, sp in db.execute("SELECT game_id, provider, spread FROM lines WHERE spread IS NOT NULL"):
    pr = ['Draft Kings', 'Bovada', 'ESPN BET', 'consensus']
    if prov in pr and (g not in line or pr.index(prov) < line[g][0]): line[g] = (pr.index(prov), sp)
hist = collections.defaultdict(list)
SEASON = {r[0]: r[-1] for r in games}
rows = []
def lost(team, g):
    h = hist[(team, SEASON[g])][-5:]
    if len(h) < 4 or (g, team) not in box: return None
    cur = box[(g, team)]
    tm = sum(sum(m for m, _ in b.values()) for b in h) / len(h)  # team minutes per game (~200)
    res = dict(n=0, share=0.0, gs=0.0, gsrep=0.0, stars=0, big=0, bigshare=0.0)
    allp = set().union(*[b.keys() for b in h])
    for a in allp:
        played = [b[a] for b in h if a in b and b[a][0] > 0]
        if len(played) < 3: continue
        mpg = np.mean([m for m, _ in played]); gs = np.mean([s for _, s in played])
        if mpg < 15: continue
        if a in cur and cur[a][0] > 0: continue
        res['n'] += 1; res['share'] += mpg / tm * 5
        res['gs'] += gs; res['gsrep'] += gs - 0.25 * mpg  # replacement: ~0.25 game score per minute
        res['stars'] += gs >= 12
        if mpg >= 25: res['big'] += 1; res['bigshare'] += mpg / tm * 5
    return res
for g, start, ht, at, neu, hp, ap, he, ae, season in games:
    if ht in d1 and at in d1 and he is not None and ae is not None:
        lh, la = lost(ht, g), lost(at, g)
        if lh and la:
            rows.append(dict(season=season, g=g, margin=hp - ap, elo=he - ae, h=0 if neu else 1, line=line.get(g, (0, None))[1], lh=lh, la=la, date=start[:10]))
    for t in (ht, at):
        if (g, t) in box: hist[(t, season)].append(box[(g, t)])
print('games', len(rows), 'with line', sum(r['line'] is not None for r in rows))
for key in ['n', 'share', 'gs', 'gsrep', 'stars', 'big', 'bigshare']:
    x = np.array([r['la'][key] - r['lh'][key] for r in rows])  # opponent lost minus home lost
    X = np.column_stack([[r['elo'] for r in rows], [r['h'] for r in rows], x]); y = np.array([r['margin'] for r in rows])
    b, *_ = np.linalg.lstsq(X, y, rcond=None); res = y - X @ b; se = np.sqrt(res @ res / (len(y) - 3) * np.linalg.inv(X.T @ X)[2, 2])
    L = [r for r in rows if r['line'] is not None]
    xl = np.array([r['la'][key] - r['lh'][key] for r in L]); yl = np.array([r['margin'] + r['line'] for r in L])  # margin minus line-implied margin
    bl = (xl @ yl) / (xl @ xl) if xl @ xl else 0; rl = yl - bl * xl; sel = np.sqrt(rl @ rl / (len(yl) - 1) / (xl @ xl)) if xl @ xl else 0
    print(f"{key:6s} vs Elo: {b[2]:+.2f} pts (se {se:.2f})  | residual vs line: {bl:+.2f} pts (se {sel:.2f})  | games with any: {int((x != 0).sum())}, mean |x| {np.abs(x[x!=0]).mean():.2f}")
cnt = collections.Counter(r['lh']['n'] + r['la']['n'] for r in rows); print('absent regulars per game', sorted(cnt.items()))
# does the line move with absences? line-implied margin vs Elo margin
L = [r for r in rows if r['line'] is not None]
X = np.column_stack([[r['elo'] for r in L], [r['h'] for r in L], [r['la']['n'] - r['lh']['n'] for r in L]]); y = np.array([-r['line'] for r in L])
b, *_ = np.linalg.lstsq(X, y, rcond=None); print(f"line's own shift per absent regular (vs Elo): {b[2]:+.2f} pts")
X = np.column_stack([[r['elo'] for r in L], [r['h'] for r in L], [r['la']['gsrep'] - r['lh']['gsrep'] for r in L]]); b, *_ = np.linalg.lstsq(X, y, rcond=None); print(f"line's own shift per gsrep point: {b[2]:+.2f}")

print('--- per season, minutes-share measure vs Elo | vs line')
for sea in sorted({r['season'] for r in rows}):
    R=[r for r in rows if r['season']==sea]; x=np.array([r['la']['share']-r['lh']['share'] for r in R])
    X=np.column_stack([[r['elo'] for r in R],[r['h'] for r in R],x]); y=np.array([r['margin'] for r in R]); b,*_=np.linalg.lstsq(X,y,rcond=None)
    L=[r for r in R if r['line'] is not None]; xl=np.array([r['la']['share']-r['lh']['share'] for r in L]); yl=np.array([r['margin']+r['line'] for r in L])
    print(sea, len(R), f"{b[2]:+.2f}", f"{(xl@yl)/(xl@xl):+.2f}")
