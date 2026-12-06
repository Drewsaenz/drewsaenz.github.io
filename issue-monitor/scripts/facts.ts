/**
 * Fact pipeline CLI.
 *   npm run facts:extract -- [--watchlist id] [--dry-run] [--limit N] [--force] [--model id]
 *   npm run facts:windows -- [--watchlist id] [--out data/work]
 *   npm run facts:import  -- [--in data/work] [--model manual]
 *   npm run facts:void    -- --id N --reason "why"
 *
 * extract: for each watchlist, send the relevant passages of every unprocessed document to Claude and
 *          store the facts. Needs credentials (ANTHROPIC_API_KEY in .env, or `ant auth login`).
 *          --dry-run prints what would be sent and the token estimate, calls nothing, stores nothing.
 * windows: the no-API half of extract. Writes each batch to <out>/<watchlist>.<n>.windows.json.
 * import:  for every <name>.windows.json with a sibling <name>.facts.json ({ "facts": [...] }, the
 *          FactSchema shape with `segment` numbers from the windows file), validate and store through
 *          the same path extract uses, then rename both files to .done.
 * void:    take a wrong fact out of digests. It stays in the log; this cannot be undone.
 */
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { loadConfig, type Watchlist } from '../src/config';
import { openDb } from '../src/db';
import { listDocs } from '../src/docs';
import { loadEnv } from '../src/env';
import { EXTRACT_MODEL, FactSchema, batchPrompt, buildBatches, extractBatch, pendingDocs, storeBatch, watchlistBrief, type Batch } from '../src/extract';
import { arg, flag, log, runJob } from '../src/log';
import { INBOX_DIR, WORK_DIR } from '../src/paths';

const cmd = process.argv[2];

function chosen(all: Watchlist[]): Watchlist[] {
  const id = arg('watchlist');
  if (!id) return all;
  const w = all.filter((x) => x.id === id);
  if (w.length === 0) throw new Error(`no watchlist "${id}" in the config (have: ${all.map((x) => x.id).join(', ')})`);
  return w;
}

if (cmd === 'extract') {
  runJob('facts:extract', async () => {
    loadEnv();
    const cfg = loadConfig();
    const db = openDb();
    const dryRun = flag('dry-run');
    const limit = Number(arg('limit', '0'));
    const model = arg('model', EXTRACT_MODEL)!;
    const files = listDocs(path.resolve(arg('dir', INBOX_DIR)!));
    if (files.length === 0) throw new Error('the inbox is empty: run a collector first');
    const client = dryRun ? null : new Anthropic();
    let totalIn = 0, totalOut = 0, totalFacts = 0, failed = 0;
    for (const w of chosen(cfg.watchlists)) {
      let { pending, skipped } = pendingDocs(db, w, files, { force: flag('force') });
      if (limit) pending = pending.slice(0, limit);
      const batches = buildBatches(pending);
      const chars = batches.reduce((n, b) => n + b.segments.reduce((m, s) => m + s.text.length, 0), 0);
      log.info(`${w.id}: ${pending.length} document(s) to read, ${pending.filter((d) => d.windows.length).length} with relevant passages, ${batches.length} call(s), ~${Math.round(chars / 4)} input tokens (${skipped} already done)`);
      if (dryRun) continue;
      for (const b of batches) {
        if (b.segments.length === 0) { storeBatch(db, w, b, [], model); continue; }
        const res = await extractBatch(client!, w, b, model);
        totalIn += res.input_tokens;
        totalOut += res.output_tokens;
        if (!res.ok) { failed += 1; continue; }
        const st = storeBatch(db, w, b, res.facts, model);
        totalFacts += st.inserted;
        for (const f of res.facts) log.info(`  ${f.subject} [${f.kind}] c=${f.confidence.toFixed(1)} — ${f.detail}`);
        if (st.orphaned || st.quotesDropped) log.warn(`  ${st.orphaned} fact(s) pointed at no segment and were dropped; ${st.quotesDropped} quote(s) not found in the source were removed`);
      }
    }
    if (!dryRun) log.info(`${totalFacts} new fact(s); tokens in=${totalIn} out=${totalOut} (${model})`);
    if (failed) throw new Error(`${failed} batch(es) were declined or unparseable; their documents stay unprocessed`);
  });
} else if (cmd === 'windows') {
  runJob('facts:windows', async () => {
    const cfg = loadConfig();
    const db = openDb();
    const out = path.resolve(arg('out', WORK_DIR)!);
    fs.mkdirSync(out, { recursive: true });
    const files = listDocs(path.resolve(arg('dir', INBOX_DIR)!));
    let written = 0;
    for (const w of chosen(cfg.watchlists)) {
      const { pending, skipped } = pendingDocs(db, w, files, { force: flag('force') });
      const batches = buildBatches(pending);
      const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
      batches.forEach((b, i) => {
        if (b.segments.length === 0) { storeBatch(db, w, b, [], 'none'); return; }
        const file = path.join(out, `${w.id}.${stamp}.${i + 1}.windows.json`);
        const docs = b.docs.map((d) => ({ file: d.file, sha1: d.sha1, source_url: d.doc.meta.url, windows: d.windows.length }));
        fs.writeFileSync(file, JSON.stringify({ watchlist_id: w.id, brief: watchlistBrief(w), prompt: batchPrompt(w, b), docs, segments: b.segments }, null, 2));
        written += 1;
      });
      log.info(`${w.id}: ${batches.filter((b) => b.segments.length).length} batch file(s) (${skipped} document(s) already done)`);
    }
    log.info(`${written} file(s) in ${out}. Write <same name>.facts.json next to each ({ "facts": [...] }), then npm run facts:import`);
  });
} else if (cmd === 'import') {
  runJob('facts:import', async () => {
    const cfg = loadConfig();
    const db = openDb();
    const dir = path.resolve(arg('in', WORK_DIR)!);
    const model = arg('model', 'manual')!;
    const FileSchema = z.object({ facts: z.array(FactSchema) });
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.windows.json')).sort() : [];
    let imported = 0, inserted = 0;
    for (const name of names) {
      const wfile = path.join(dir, name);
      const ffile = wfile.replace(/\.windows\.json$/, '.facts.json');
      if (!fs.existsSync(ffile)) { log.warn(`${name}: no facts file yet, left in place`); continue; }
      const win = JSON.parse(fs.readFileSync(wfile, 'utf8'));
      const w = cfg.watchlists.find((x) => x.id === win.watchlist_id);
      if (!w) throw new Error(`${name}: watchlist "${win.watchlist_id}" is no longer in the config`);
      const { facts } = FileSchema.parse(JSON.parse(fs.readFileSync(ffile, 'utf8')));
      // Rebuild the batch from the files on disk, so quotes are checked against the full documents.
      const docs = (win.docs as { file: string; sha1: string; source_url: string; windows: number }[]).map((d) => {
        const p = pendingDocs(db, w, [{ file: d.file, collection: path.basename(path.dirname(d.file)) }], { force: true }).pending[0];
        if (!p || p.sha1 !== d.sha1) throw new Error(`${name}: ${d.file} changed or is gone since the windows were written; run facts:windows again`);
        return p;
      });
      const batch: Batch = { docs, segments: win.segments };
      const st = storeBatch(db, w, batch, facts, model);
      if (st.orphaned) throw new Error(`${name}: ${st.orphaned} fact(s) name a segment that is not in the windows file`);
      if (st.quotesDropped) log.warn(`${name}: ${st.quotesDropped} quote(s) not found in the source were removed`);
      fs.renameSync(wfile, `${wfile}.done`);
      fs.renameSync(ffile, `${ffile}.done`);
      imported += 1;
      inserted += st.inserted;
      log.info(`${name}: ${st.inserted} new fact(s), ${st.duplicates} already stored`);
    }
    log.info(`${imported} file(s) imported, ${inserted} new fact(s)`);
  });
} else if (cmd === 'void') {
  runJob('facts:void', async () => {
    const db = openDb();
    const id = Number(arg('id'));
    const reason = arg('reason');
    if (!Number.isInteger(id) || !reason) throw new Error('usage: npm run facts:void -- --id N --reason "why"');
    const row = db.prepare('SELECT subject, kind, detail FROM facts WHERE id = ?').get(id) as { subject: string; kind: string; detail: string } | undefined;
    if (!row) throw new Error(`no fact ${id}`);
    const info = db.prepare('INSERT OR IGNORE INTO fact_voids (fact_id, reason, voided_at) VALUES (?, ?, ?)').run(id, reason, new Date().toISOString());
    log.info(`${info.changes ? 'voided' : 'already voided:'} #${id} ${row.subject} [${row.kind}] ${row.detail}`);
  });
} else {
  console.error('usage: tsx scripts/facts.ts extract|windows|import|void');
  process.exit(2);
}
