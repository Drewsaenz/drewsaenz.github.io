# cfb-forecast-log

Logs my college-football win-probability forecasts next to the Kalshi market
price and the Vegas closing line, then scores them after games resolve.
Read `CLAUDE.md` for the full spec and hard rules. **This is not a trading
bot**: there are no credentials with trading permission and no order code.

## Setup

```
npm install
cp .env.example .env     # fill in CFBD_API_KEY
npm run fit              # one-time: fits config/model-v1.json on 2021-2025 (~90 CFBD calls)
```

## Weekly jobs (America/Chicago)

| Command                    | When                 |
|----------------------------|----------------------|
| `npm run ratings`          | Tue 06:00            |
| `npm run snapshot:tuesday` | Tue 07:00 (retry 12:30) |
| `npm run snapshot:pregame` | every 30 min, every day |
| `npm run resolve`          | Sun 06:00, Mon 06:00 |
| `npm run report`           | Mon 06:30            |

Run them with `npm run scheduler` (node-cron) or install `cron.example`.
`npm run snapshot:manual` writes rows that are excluded from scoring.
`snapshot:tuesday`, `snapshot:report` and `snapshot:friday` only write inside their window (Tue 07:00 to 13:00,
Wed 19:30 to 23:00, Fri 19:30 to 23:00) and only on ratings from this week's Tuesday pull. Outside the window,
`npm run snapshot:tuesday -- --force` prices the same games and stores the rows as manual.

## Progress tracker

`npm run tracker` writes `reports/tracker.html`, a one-page view of where the
current week stands: ratings, Tuesday predictions, pregame checks, grading and
the report, plus season progress, last job runs, and warnings when a job fails
or the Mac sleeps through a pregame window. Once games are graded it adds a
results section: Brier tiles for the model, Kalshi and Vegas, accuracy by week,
cumulative hypothetical profit, and a calibration chart, each with a table
view. It reads only the local database
and `data/jobs.log`; it makes no network calls and writes nothing to the
database. The cron file regenerates it every 15 minutes and the page reloads
itself every 5. Open it with `open reports/tracker.html`.

## First-run checks

- Kalshi: the series ticker in `config/kalshi.json` is verified against
  `GET /series/{ticker}` on the first snapshot and `series_confirmed` is set.
- FEI: `config/fei.json` holds the page URL pattern; the parser is header
  driven (needs `Team` and `FEI` columns). Unmapped team names fail the job;
  add them to `config/team-aliases.json`.
- Overrides: `SEASON=` and `WEEK=` env vars force a season/week.

## Development

```
npm run typecheck
npm test
```

## Private shared site (for someone with no access to this Mac)

`npm run share` builds `data/share/`: a static copy of Forecast Desk, Football and Basketball, every tab but Health.
`npm run share -- --deploy` uploads it to a Cloudflare Pages site that sits behind an email login. It refuses to upload
unless the site answers a logged-out request with Cloudflare's login redirect. Preview the copy locally with
`node scripts/share-preview.js` (http://localhost:3312).

One-time setup:

1. Create a free Cloudflare account (dash.cloudflare.com).
2. My Profile > API Tokens > Create Token > Custom token: permission **Account / Cloudflare Pages / Edit**. Copy the token.
3. Add to `.env` (the account ID is in the dashboard URL and on the Workers & Pages overview):
   ```
   CLOUDFLARE_API_TOKEN=...
   CLOUDFLARE_ACCOUNT_ID=...
   SHARE_PROJECT=pick-a-name        # the Pages project name
   SHARE_SITE=https://pick-a-name.pages.dev   # the address Cloudflare shows for it (it may add a suffix)
   ```
4. (Nothing to do in the dashboard: its Create flow now makes Workers, not Pages.)
5. `npm run share -- --first` creates the Pages project and uploads a placeholder page, no data. Its output shows the
   site's address; put that in `SHARE_SITE` if it differs from `https://<SHARE_PROJECT>.pages.dev`.
6. Switch on the login. In the project: Settings > General > **Enable access policy**. Then **Manage** on that policy >
   Access > Applications > the project > Configure > under Public hostname delete the `*` in Subdomain > Save (rename the
   application if it complains). Back in the project settings, select Enable access policy again so previews are covered
   too: there should be two applications, `<name>.pages.dev` and `*.<name>.pages.dev`.
7. In each application's policy: Action Allow, Include **Emails**: yours and Nick's. Login method: One-time PIN.
8. Open the site in a private window: it must ask for an email. Then `npm run share -- --deploy`.
9. Add the hourly cron line from `cron.example`.
