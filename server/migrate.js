import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createBackupSnapshot, initDb } from './db.js';
import { hashPassword, PASSWORD_MAX_LEN, PASSWORD_MIN_LEN, USERNAME_RE } from './auth.js';

const [,, username = 'alex', password, sourceArg] = process.argv;

if (!USERNAME_RE.test(username)) {
  console.error('Username must be 3-24 characters (letters, numbers, _ or -).');
  process.exit(1);
}

if (!password || password.length < PASSWORD_MIN_LEN || password.length > PASSWORD_MAX_LEN) {
  console.error(`Usage: npm run migrate -- <username> <password-${PASSWORD_MIN_LEN}-to-${PASSWORD_MAX_LEN}-chars> [path-to-json]`);
  process.exit(1);
}

const candidates = [
  sourceArg,
  path.resolve('data/users/exam.json'),
  path.resolve('ritualflow-db.json')
].filter(Boolean);

const sourcePath = candidates.find((p) => fs.existsSync(p));
if (!sourcePath) {
  console.error('No legacy JSON file found. Checked:', candidates.join(', '));
  process.exit(1);
}

const rawJson = fs.readFileSync(sourcePath, 'utf8');
const parsed = JSON.parse(rawJson); // Fail fast if JSON is malformed
if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
  console.error('Legacy JSON must be a top-level object.');
  process.exit(1);
}

const passwordHash = await hashPassword(password);
const db = initDb();
const now = new Date().toISOString();

try {
  db.transaction(() => {
    let user = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (!user) {
      const userId = crypto.randomUUID();
      db.prepare(
        'INSERT INTO users (id, username, display_name, avatar, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(userId, username, username, '🎓', passwordHash, now);
      user = { id: userId };
    }

    db.prepare(`
      INSERT INTO user_states (user_id, state_json, version, updated_at)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        state_json = excluded.state_json,
        version = version + 1,
        updated_at = excluded.updated_at
    `).run(user.id, rawJson, now);

    createBackupSnapshot(db, user.id, rawJson, `Imported from ${path.basename(sourcePath)}`);
  })();
} finally {
  db.close();
}

console.log(`Migrated ${sourcePath} into SQLite user "${username}" with an initial safety snapshot.`);