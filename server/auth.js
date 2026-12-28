import crypto from 'node:crypto';
import { promisify } from 'node:util';
import {
  COOKIE_NAME,
  parseCookieHeader,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  SESSION_TTL_MS,
  USERNAME_RE
} from '../shared/validation.js';

export { PASSWORD_MAX_LEN, PASSWORD_MIN_LEN, USERNAME_RE };

const scryptAsync = promisify(crypto.scrypt);
const DUMMY_HASH = '00000000000000000000000000000000:' + '0'.repeat(128);
const SALT_HEX_RE = /^[0-9a-f]{32}$/i;
const KEY_HEX_RE = /^[0-9a-f]{128}$/i;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!SALT_HEX_RE.test(salt) || !KEY_HEX_RE.test(keyHex)) return false;

  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scryptAsync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export async function verifyDummyPassword(password) {
  const safeInput = typeof password === 'string' ? password.slice(0, PASSWORD_MAX_LEN) : '';
  await verifyPassword(safeInput, DUMMY_HASH);
}

export function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function parseCookies(cookieHeader = '') {
  return parseCookieHeader(cookieHeader);
}

export function createSession(db, userId) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const now = new Date().toISOString();
  const expiresAt = Date.now() + SESSION_TTL_MS;

  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash, userId, expiresAt, now);

  return rawToken;
}

export function deleteSession(db, rawToken) {
  if (!rawToken) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
}

export function setSessionCookie(res, rawToken) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res) {
  const parts = [
    `${COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function getRawSessionToken(req) {
  const cookies = parseCookies(req.headers.cookie);
  return cookies[COOKIE_NAME] || null;
}

export function requireAuth(db) {
  const findSessionStmt = db.prepare(`
    SELECT u.id, u.username, u.display_name AS displayName, u.avatar, s.expires_at AS expiresAt
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `);
  const deleteSessionStmt = db.prepare('DELETE FROM sessions WHERE token_hash = ?');

  return (req, res, next) => {
    const rawToken = getRawSessionToken(req);
    if (!rawToken) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const tokenHash = hashToken(rawToken);
    const row = findSessionStmt.get(tokenHash);
    if (!row || row.expiresAt <= Date.now()) {
      if (row) deleteSessionStmt.run(tokenHash);
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Session expired' });
    }

    req.user = {
      id: row.id,
      username: row.username,
      displayName: row.displayName,
      avatar: row.avatar
    };
    next();
  };
}