# Proposal: availability models for CBB (v3-avail, v4-anchor-avail)

Status: **design only, nothing built, waiting on Drew's OK** (2026-12-12). Nothing here logs rows.

## The question

Does knowing who will not play, from the news, beat Kalshi and the line before they price it? v1-blend and v2-anchor
only know team ratings. `news_facts` now holds who is out. This uses it the way football's v4/v5 did, minus the
mistakes the 2026-12-07 football audit found.

## What the box scores say (measured 2026-12-12)

2027 player box scores pulled (41 calls, 48,114 rows, 2,142 games). Season to date, 1,047 D-I games where both teams
had 4+ prior box scores:

- **Regular** (leak-free, prior games only): played in 3 or more of the team's last 5 games and averaged 15+ minutes in
  them. **Absent** = a regular with no minutes in this game. 48% of games have at least one absent regular on one side
  (548 none, 351 one, 112 two, 36 three or more).
- Home margin regressed on pre-game Elo diff + home + (absences of the opponent minus own), in points:

| Absence measure | Effect vs Elo | Left over after the line |
|---|---|---|
| Per absent regular | +0.53 (se 0.55) | -0.03 (se 0.45) |
| Per regular, weighted by minutes share (30 mpg ~ 0.75) | +1.13 (se 0.96) | +0.32 (se 0.79) |
| Per absent 25+ mpg regular | +0.72 (se 0.94) | +0.68 (se 0.77) |
| Game score above replacement (0.25/min) | +0.12/pt (se 0.16) | +0.14/pt (se 0.13) |

- The line itself moves +0.56 points per absent regular beyond Elo, about the size of the effect.

**Read:** one season is too little to see it. Every estimate is inside its noise. The direction is right and the size,
roughly a point for a 30-minute player, is in line with what the line already does. A box-score absence is mostly a
known one (a player out for weeks, a coach's rotation), which the line has priced. That is the same finding as
football: the possible edge is only in **fresh** news, before the line moves, and that needs the news facts, not box
scores. Box scores give the size of a missing player. The news gives the timing.

So the weights must come from more data. The ask below is a past-season player backfill.

## v3-avail (`model_version = 'v3-avail'`)

v1-blend, shifted by who the news says will not play:

```
logit(p3) = logit(v1) + k * (lost(opponent) - lost(yes team))      k = 4 * phi(0) / vegas_sd = 0.146 per point
lost(team) = sum over the team's regulars of  beta * share * status_weight
```

- **share** = player's minutes per game over the team's last 5 games x 5 / team minutes per game (a 40-minute player = 1).
  Optionally times relative value (game score above replacement vs team average), if the fit says it earns its place.
- **beta** = points per full-share player missing. Fit on 2021-2026 box scores (needs the backfill). Until then the
  prior is 1.2 (today's single-season estimate, rounded).
- **Status weights** (priors): out 1, doubtful 0.75, questionable 0.4, probable 0.1, available/returning 0.
  Game-time decision = questionable.
- Team cap: 6 points.
- **Long absences fix themselves.** A player who missed 3 of the last 5 is no longer a regular, so he costs nothing.
  Football double-counted a starter who had been out for weeks (the ratings had already absorbed it). Here the rule
  drops him after his third missed game.
- No news for a team = no adjustment. v3 never reads box scores of the game being priced.

## Which news counts (the football audit's rules, ported)

For each player, from facts with `game_ref` upcoming or season, confidence >= 0.5, **posted since the team's previous
tip** (season-long statuses stated earlier still count; recaps never count):

1. **Official availability report** (NCAA D-I MBB report, SEC, Big 12, A-10; fetchers not built yet) posted since the
   previous game is the whole truth up to its posting time: listed players get its status, unlisted count as
   available. Later news can add to it or lower a Questionable; it cannot lower an Out.
2. Otherwise a status counts when **2 outlets** say it, or **RotoWire alone** (one blurb per player, sourced to the
   school or coach). The status used is the most severe one more than half of the outlets support.
3. Each outlet's latest word counts once. Same outlet, same instant, two statuses: the more severe.
4. News within 3 hours after the previous tip is about that game (a recap), not the next.
5. Coaching changes: listed, weighted 0 (as football: no evidence they matter).

## v4-anchor-avail (`model_version = 'v4-anchor-avail'`)

v2-anchor's formula and coefficients with v3 in place of v1:
`sigmoid(a*logit(vegas) + b*logit(v3))`, plus the availability term again only for **fresh** news, faded:

- Fresh = a status first reported after the line was first posted that day is hard to know; the proxy is "first
  reported since the team's previous game and the player played that game". A player already out last game is priced.
- Fade: full weight at the morning snapshot, half at pregame (the line has had all day). A prior, like football's fade.

## Checks that come with it

- **Grade the news.** After each game, compare every upcoming fact with the box score: an "out" player who played, a
  "questionable" who sat. Accuracy by outlet, in the report. This is the evidence for the 2-outlet and RotoWire rules.
- `npm run avail:check` previews today's games: every player, status, outlets, points.
- Scored like every model: Brier vs Kalshi and the line, morning and pregame, one market per game.

## What it needs (and costs)

| Step | API calls | Notes |
|---|---|---|
| Player box scores in `daily` (yesterday + today) | ~3/day | Keeps "regular" and news grading current |
| Past-season player box scores, 2021-2026 | ~1,000 once | Fits beta and the value term on ~30k games (se ~0.1 instead of ~1). Leaves ~26k calls this month for both sports |
| Official report fetchers | 0 CBBD | NCAA report is referrer-checked (HD Intelligence); SEC page is plain. Same pattern as TranscriptGPT's `availability.js` |
| Haiku extraction | ~$1/day at current volume | Already running once the cron is installed |

## Decisions for Drew

1. Build v3-avail and v4-anchor-avail as above (logged next to v1/v2 from the next morning snapshot)?
2. Run the ~1,000-call past-season player backfill so beta is fit, not a prior?
3. Fetch the official reports (NCAA, SEC first)?
