# Proposal: availability models for CBB (v3-avail, v4-anchor-avail)

Status: **built and logging** (Drew: "Yes, build them", 2026-12-12). See CLAUDE.md "Availability models" for what shipped. The player backfill
Drew approved ("Backfill only first") is done and the weights below are fit on it.

## The question

Does knowing who will not play, from the news, beat Kalshi and the line before they price it? v1-blend and v2-anchor
only know team ratings. `news_facts` now holds who is out. This uses it the way football's v4/v5 did, minus the
mistakes the 2026-12-07 football audit found.

## What the box scores say (measured 2026-12-12, 2021-2027)

Player box scores for 2021-2027 are stored (2021-2026 backfill: 1,101 calls, 713k rows; 2027: 41 calls). 29,307 D-I
games where both teams had 4+ prior box scores that season (28,118 with a line):

- **Regular** (leak-free, prior games only): played in 3 or more of the team's last 5 games and averaged 15+ minutes in
  them. **Absent** = a regular with no minutes in this game. 44% of games have at least one absent regular on one side
  (16,473 none, 9,248 one, 2,793 two, 795 three or more).
- Home margin regressed on pre-game Elo diff + home + (opponent's absences minus own), in points. "After the line" =
  actual margin minus the line's margin, regressed on the same absence term:

| Absence measure | Effect vs Elo | Left over after the line |
|---|---|---|
| Per absent regular | +0.58 (se 0.09) | +0.37 (se 0.09) |
| **Per regular, weighted by minutes share** (40 mpg = 1, 30 mpg ~ 0.75) | **+1.11 (se 0.15)** | **+0.74 (se 0.14)** |
| Per absent 25+ mpg regular | +1.10 (se 0.14) | +0.80 (se 0.13) |
| 25+ mpg regulars, minutes share | +1.50 (se 0.19) | +1.07 (se 0.18) |
| Game score above replacement (0.25/min) | +0.18/pt (se 0.03) | +0.12/pt (se 0.03) |
| Absent regular averaging 12+ game score ("star") | +1.43 (se 0.31) | +0.93 (se 0.30) |

- Minutes-share measure by season, vs Elo / after the line: 2021 +1.63/+0.90, 2022 +1.29/+0.78, 2023 +1.34/+1.34,
  2024 +0.64/+0.37, 2025 +1.07/+0.51, 2026 +0.68/+0.53, 2027 +1.13/+0.32. **Positive after the line in every season.**
- The line itself moves only +0.22 points per absent regular beyond Elo, against an effect of +0.58.

**Read:** a missing regular is worth about a point per full minutes share, and **the line prices only about a third of
it.** About two thirds survives the line in every season.

**Caveat: this is an upper bound for news.** Here the absence is read off the game's own box score, which is hindsight.
Part of what survives the line is late scratches that nobody, line or news, knew about at line time. The news layer can
capture this only for players it reports out before the snapshot. How much it captures is what v3/v4 would measure, and
what the news grading (below) checks. One season alone (2027, 1,047 games) could not see any of this; six could.

**Chosen measure:** minutes share, beta 1.1 points vs ratings (the v3 term) and 0.74 left after the line (the v4 term).
The 25+ mpg version is a little stronger but adds a cutoff. Game score adds a value term that is no better per unit of
noise. Both stay as checks in `scripts/absence-check.py`.

## v3-avail (`model_version = 'v3-avail'`)

v1-blend, shifted by who the news says will not play:

```
logit(p3) = logit(v1) + k * (lost(opponent) - lost(yes team))      k = 4 * phi(0) / vegas_sd = 0.146 per point
lost(team) = sum over the team's regulars of  beta * share * status_weight
```

- **share** = player's minutes per game over the team's last 5 games x 5 / team minutes per game (a 40-minute player = 1).
  Optionally times relative value (game score above replacement vs team average), if the fit says it earns its place.
- **beta** = 1.1 points per full-share player missing (fit on 2021-2027 box scores vs Elo, se 0.15).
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

1. **Official availability report** (NCAA D-I MBB, SEC, Big 12, A-10, ACC, Big East, Big Ten and MVC fetched since 2026-12-12) posted since the
   previous game is the whole truth up to its posting time: listed players get its status, unlisted count as
   available. Later news can add to it or lower a Questionable; it cannot lower an Out.
2. Otherwise a status counts when **2 outlets** say it, or **RotoWire alone** (one blurb per player, sourced to the
   school or coach). The status used is the most severe one more than half of the outlets support.
3. Each outlet's latest word counts once. Same outlet, same instant, two statuses: the more severe.
4. News within 3 hours after the previous tip is about that game (a recap), not the next.
5. Coaching changes: listed, weighted 0 (as football: no evidence they matter).

## v4-anchor-avail (`model_version = 'v4-anchor-avail'`)

v2-anchor's formula and coefficients with v1, plus the availability term with the size left after the line, **0.74
points per full share** (fit), for **fresh** news only, faded:
`sigmoid(a*logit(vegas) + b*logit(v1) + k * 0.74 * fresh_share_diff)`. (Using v3 inside the anchor would add only
b x 1.1 = 0.2 points; the fit says the line leaves 0.74.)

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
| Past-season player box scores, 2021-2026 | done (1,101) | 2026-12-12 |
| Official report fetchers | 0 CBBD | Built 2026-12-12 (SEC, NCAA, Big 12, A-10, ACC, Big East, Big Ten, MVC): see CLAUDE.md "Official availability reports" |
| Haiku extraction | ~$1/day at current volume | Already running once the cron is installed |

## Decisions for Drew

1. Build v3-avail and v4-anchor-avail as above (logged next to v1/v2 from the next morning snapshot)?
2. ~~Past-season player backfill~~ done 2026-12-12; beta fit above.
3. ~~Fetch the official reports (NCAA, SEC first)?~~ built 2026-12-12.
