import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(SERVER_DIR, '..');
export const DEFAULT_DB_PATH = path.resolve(APP_ROOT, 'data/ritualflow.db');
export const MAX_BACKUPS_PER_USER = 25;

const stmtCache = new WeakMap();

function getDbStmts(db) {
  let cached = stmtCache.get(db);
  if (!cached) {
    cached = {
      insertBackup: db.prepare(
        'INSERT INTO backups (user_id, label, state_json, created_at) VALUES (?, ?, ?, ?)'
      ),
      pruneBackups: db.prepare(`
        DELETE FROM backups
        WHERE user_id = ?
          AND id NOT IN (
            SELECT id FROM backups
            WHERE user_id = ?
            ORDER BY id DESC
            LIMIT ?
          )
      `),
      purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?')
    };
    stmtCache.set(db, cached);
  }
  return cached;
}

export function initDb(dbPath = process.env.DB_PATH || DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      display_name TEXT NOT NULL,
      avatar TEXT NOT NULL DEFAULT '🎓',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_states (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      state_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      state_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ical_tokens (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_backups_user_id ON backups(user_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_ical_tokens_hash ON ical_tokens(token_hash);
  `);

  return db;
}

export function createBackupSnapshot(db, userId, stateJson, label = 'Auto snapshot') {
  const now = new Date().toISOString();
  const stmts = getDbStmts(db);

  const tx = db.transaction(() => {
    const info = stmts.insertBackup.run(userId, label, stateJson, now);
    stmts.pruneBackups.run(userId, userId, MAX_BACKUPS_PER_USER);
    return { id: Number(info.lastInsertRowid), label, createdAt: now };
  });

  return tx();
}

export function purgeExpiredSessions(db) {
  getDbStmts(db).purgeSessions.run(Date.now());
}