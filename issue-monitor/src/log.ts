const stamp = () => new Date().toISOString();

export const log = {
  info: (msg: string, ...rest: unknown[]) => console.log(`${stamp()} INFO  ${msg}`, ...rest),
  warn: (msg: string, ...rest: unknown[]) => console.warn(`${stamp()} WARN  ${msg}`, ...rest),
  error: (msg: string, ...rest: unknown[]) => console.error(`${stamp()} ERROR ${msg}`, ...rest),
};

/** Fail loud: a thrown error is printed and the process exits non-zero. */
export async function runJob(name: string, body: () => Promise<void>): Promise<void> {
  const started = Date.now();
  log.info(`[${name}] start`);
  try {
    await body();
    log.info(`[${name}] done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (err) {
    log.error(`[${name}] FAILED:`, err instanceof Error ? err.stack ?? err.message : err);
    process.exitCode = 1;
  }
}

export function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
export const flag = (name: string) => process.argv.includes(`--${name}`);
