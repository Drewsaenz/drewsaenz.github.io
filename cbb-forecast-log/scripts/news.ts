/**
 * npm run news:extract [-- --dry-run] [--max N]
 *   Reads data/transcripts/ (TranscriptGPT's "cbb shows" and "cbb rss news"), sends availability windows to Haiku,
 *   stores facts in news_facts. --dry-run sizes the job with no API calls. Files already processed are skipped.
 * npm run news:facts [-- --team "Kansas"]   recent stored facts
 * npm run news:availability [-- --dir data/availability]
 *   Official reports saved by TranscriptGPT's availability.js (sec-mbb, ncaa-mbb) -> news_facts, model
 *   'availability-report', confidence 1. No API calls. Reports already stored (same file hash) are skipped.
 */
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { openDb } from '../src/db';
import { loadEnv } from '../src/env';
import { loadAliases } from '../src/kalshi';
import { log, runJob } from '../src/log';
import { NEWS_MODEL, alreadyProcessed, extractFacts, listFiles, parseFile, relevantWindows, sha1, storeFacts } from '../src/news';
import { DATA_DIR } from '../src/paths';
import { seasonFor } from '../src/season';
import { ingestReports, listReportFiles } from '../src/availability';

const cmd = process.argv[2];
const args = process.argv.slice(3);
const flag = (k: string) => args.includes(k);
const val = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);

runJob(`cbb:news:${cmd}`, async () => {
  loadEnv();
  const db = openDb();
  if (cmd === 'extract') {
    const dir = path.join(DATA_DIR, 'transcripts');
    const max = Number(val('--max') ?? Infinity);
    const dry = flag('--dry-run');
    const season = seasonFor(new Date());
    const aliases = loadAliases();
    const client = dry ? null : new Anthropic();
    let files = 0, calls = 0, chars = 0, facts = 0, inTok = 0, outTok = 0;
    for (const file of listFiles(dir)) {
      if (files >= max) break;
      const md = fs.readFileSync(file, 'utf8');
      const { meta, lines } = parseFile(md, file);
      const hash = sha1(md);
      if (alreadyProcessed(db, meta.url, hash)) continue;
      const ws = relevantWindows(lines);
      files++;
      const c = ws.reduce((a, w) => a + w.text.length, 0);
      chars += c;
      calls += Math.ceil(c / 24_000);
      if (dry) continue;
      const r = ws.length ? await extractFacts(client!, meta, ws) : { facts: [], input_tokens: 0, output_tokens: 0 };
      inTok += r.input_tokens;
      outTok += r.output_tokens;
      facts += storeFacts(db, meta, r.facts, season, aliases, { file: path.relative(DATA_DIR, file), sha1: hash, windows: ws.length, input_tokens: r.input_tokens, output_tokens: r.output_tokens, model: NEWS_MODEL });
    }
    if (dry) log.info(`would process ${files} files: about ${calls} calls, ~${Math.round(chars / 4 / 1000)}k input tokens of transcript text (plus ~1k prompt per call)`);
    else log.info(`${files} files, ${facts} new facts, ${inTok} input / ${outTok} output tokens (${NEWS_MODEL})`);
    return;
  }
  if (cmd === 'availability') {
    const dir = val('--dir') ?? path.join(DATA_DIR, 'availability');
    const files = listReportFiles(dir);
    if (files.length === 0) {
      log.info(`no report files under ${path.relative(process.cwd(), dir)} yet`);
      return;
    }
    const r = ingestReports(db, files, seasonFor(new Date()), loadAliases());
    log.info(`${files.length} files: ${r.reports} team reports stored (${r.facts} facts), ${r.skipped} already stored`);
    if (r.unmapped.length) throw new Error(`report teams with no CBBD school (add to config/team-aliases.json kalshi): ${r.unmapped.join(', ')}`);
    return;
  }
  if (cmd === 'facts') {
    const team = val('--team');
    const rows = db.prepare(`SELECT as_of, COALESCE(team, team_raw) AS team, player, athlete_id IS NOT NULL AS matched, status, game_ref, confidence, source_channel, detail
      FROM news_facts WHERE (? IS NULL OR team = ?) ORDER BY as_of DESC LIMIT 60`).all(team ?? null, team ?? null);
    console.table(rows);
    return;
  }
  throw new Error(`unknown command "${cmd}" (extract | facts)`);
});
