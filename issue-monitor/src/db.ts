import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DATA_DIR, SCHEMA_PATH } from './paths';

export type Db = Database.Database;

export function openDb(file?: string): Db {
  const dbPath = file ?? process.env.DB_PATH ?? path.join(DATA_DIR, 'monitor.db');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  return db;
}
