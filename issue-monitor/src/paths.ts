import path from 'node:path';

/** Project root (the directory containing package.json). */
export const ROOT = path.resolve(__dirname, '..');
export const CONFIG_DIR = path.join(ROOT, 'config');
export const DATA_DIR = path.join(ROOT, 'data');
/** Collected documents, one markdown file each: data/inbox/<collection>/<title>.md */
export const INBOX_DIR = path.join(DATA_DIR, 'inbox');
export const WORK_DIR = path.join(DATA_DIR, 'work');
export const REPORTS_DIR = path.join(ROOT, 'reports');
export const SCHEMA_PATH = path.join(ROOT, 'db', 'schema.sql');
