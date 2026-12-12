import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths';

const stamp = () => new Date().toISOString();
export const log = {
  info: (msg: string) => console.log(`${stamp()} INFO  ${msg}`),
  warn: (msg: string) => console.warn(`${stamp()} WARN  ${msg}`),
  error: (msg: string) => console.error(`${stamp()} ERROR ${msg}`),
};

/** Fail loud: errors print and exit non-zero. Outcome lines go to data/jobs.log (cron sends all output there too). */
export async function runJob(name: string, body: () => Promise<void>): Promise<void> {
  const started = Date.now();
  log.info(`[${name}] start`);
  try {
    await body();
    record(`${stamp()} INFO  [${name}] done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (err) {
    log.error(`[${name}] FAILED: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    record(`${stamp()} ERROR [${name}] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

function record(line: string): void {
  console.log(line);
  if (process.env.NODE_TEST_CONTEXT) return;
  try {
    const file = path.join(DATA_DIR, 'jobs.log');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(file)) {
      const out = fs.fstatSync(1);
      const target = fs.statSync(file);
      if (out.dev === target.dev && out.ino === target.ino) return; // cron: stdout is jobs.log already
    }
    fs.appendFileSync(file, `${line}\n`);
  } catch {
    /* logging never changes the result */
  }
}
