import {
  AUTO_BACKUP_INTERVAL_MS,
  COOKIE_NAME,
  createDefaultState,
  ICAL_TOKEN_RE,
  isPlainObject,
  MAX_BACKUPS_PER_USER,
  MAX_JSON_BYTES,
  parseCookieHeader,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  sanitizeIncomingState,
  SESSION_TTL_MS,
  sliceCodePoints,
  USERNAME_RE
} from '../shared/validation.js';
import { generateIcalFeed } from '../shared/ical.js';

const PBKDF2_ITERATIONS = 100_000;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const REGISTER_LIMIT = 10;
const LOGIN_FAIL_LIMIT = 25;
const ICAL_LIMIT = 120;
const DUMMY_HASH = `pbkdf2$${PBKDF2_ITERATIONS}$${'0'.repeat(32)}$${'0'.repeat(64)}`;
const SALT_HEX_RE = /^[0-9a-f]{32}$/i;
const KEY_HEX_RE = /^[0-9a-f]{64}$/i;

const textEncoder = new TextEncoder();

function makeShortId(prefix) {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function derivePbkdf2(password, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > PBKDF2_ITERATIONS) return false;
  if (!SALT_HEX_RE.test(parts[2]) || !KEY_HEX_RE.test(parts[3])) return false;

  const expected = hexToBytes(parts[3]);
  const actual = await derivePbkdf2(password, hexToBytes(parts[2]), iterations);
  return timingSafeEqualBytes(expected, actual);
}

async function verifyDummyPassword(password) {
  const safeInput = typeof password === 'string' ? password.slice(0, PASSWORD_MAX_LEN) : '';
  await verifyPassword(safeInput, DUMMY_HASH);
}

async function hashToken(rawToken) {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(rawToken));
  return bytesToHex(new Uint8Array(digest));
}

function randomTokenHex() {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

function buildSecurityHeaders(isHttps) {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    ...(isHttps ? ['upgrade-insecure-requests'] : [])
  ].join('; ');

  return {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cache-Control': 'no-store'
  };
}

function jsonResponse(data, status, isHttps, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildSecurityHeaders(isHttps),
      ...extraHeaders
    }
  });
}

function makeSessionCookie(rawToken, isHttps) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function makeClearSessionCookie(isHttps) {
  const parts = [
    `${COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function getRawSessionToken(request) {
  const cookies = parseCookieHeader(request.headers.get('Cookie') || '');
  return cookies[COOKIE_NAME] || null;
}

async function readJsonBody(request) {
  const lenHeader = request.headers.get('Content-Length');
  if (lenHeader && Number(lenHeader) > MAX_JSON_BYTES) {
    return { status: 413, error: 'Payload too large (max 2MB).' };
  }

  if (!request.body) return { data: {} };

  // Stream with a strict byte cap so chunked bodies without Content-Length cannot exhaust Worker memory
  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_JSON_BYTES) {
        await reader.cancel();
        return { status: 413, error: 'Payload too large (max 2MB).' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) return { data: {} };

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return { data: JSON.parse(new TextDecoder().decode(merged)) };
  } catch {
    return { status: 400, error: 'Invalid JSON payload.' };
  }
}

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'local'
  );
}

async function checkAndIncrementRateLimit(db, bucketKey, maxAttempts) {
  const now = Date.now();
  const nextReset = now + RATE_WINDOW_MS;

  await db.prepare('DELETE FROM auth_attempts WHERE reset_at <= ?').bind(now).run();

  const existing = await db
    .prepare('SELECT count, reset_at FROM auth_attempts WHERE bucket_key = ?')
    .bind(bucketKey)
    .first();

  if (existing && existing.reset_at > now && existing.count >= maxAttempts) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((existing.reset_at - now) / 1000)) };
  }

  if (existing && existing.reset_at > now) {
    await db
      .prepare('UPDATE auth_attempts SET count = count + 1 WHERE bucket_key = ?')
      .bind(bucketKey)
      .run();
  } else {
    await db
      .prepare(
        'INSERT INTO auth_attempts (bucket_key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(bucket_key) DO UPDATE SET count = 1, reset_at = excluded.reset_at'
      )
      .bind(bucketKey, nextReset)
      .run();
  }

  return { allowed: true, retryAfterSec: 0 };
}

async function clearRateLimit(db, bucketKey) {
  await db.prepare('DELETE FROM auth_attempts WHERE bucket_key = ?').bind(bucketKey).run();
}

async function createSession(db, userId) {
  const rawToken = randomTokenHex();
  const tokenHash = await hashToken(rawToken);
  const now = new Date().toISOString();
  const expiresAt = Date.now() + SESSION_TTL_MS;

  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, expiresAt, now)
    .run();

  return rawToken;
}

async function deleteSession(db, rawToken) {
  if (!rawToken) return;
  const tokenHash = await hashToken(rawToken);
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

async function authenticateRequest(db, request, isHttps) {
  const rawToken = getRawSessionToken(request);
  if (!rawToken) {
    return { response: jsonResponse({ error: 'Authentication required' }, 401, isHttps) };
  }

  const tokenHash = await hashToken(rawToken);
  const row = await db
    .prepare(`
      SELECT u.id, u.username, u.display_name AS displayName, u.avatar, s.expires_at AS expiresAt
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `)
    .bind(tokenHash)
    .first();

  if (!row || row.expiresAt <= Date.now()) {
    if (row) {
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    }
    return {
      response: jsonResponse(
        { error: 'Session expired' },
        401,
        isHttps,
        { 'Set-Cookie': makeClearSessionCookie(isHttps) }
      )
    };
  }

  return {
    user: {
      id: row.id,
      username: row.username,
      displayName: row.displayName,
      avatar: row.avatar
    }
  };
}

function buildBackupBatch(db, userId, stateJson, label, now) {
  return [
    db
      .prepare('INSERT INTO backups (user_id, label, state_json, created_at) VALUES (?, ?, ?, ?)')
      .bind(userId, label, stateJson, now),
    db
      .prepare(`
        DELETE FROM backups
        WHERE user_id = ?
          AND id NOT IN (
            SELECT id FROM backups
            WHERE user_id = ?
            ORDER BY id DESC
            LIMIT ?
          )
      `)
      .bind(userId, userId, MAX_BACKUPS_PER_USER)
  ];
}

function verifyCsrf(request, url, isHttps) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return null;

  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    return jsonResponse({ error: 'Cross-site request blocked.' }, 403, isHttps);
  }

  const origin = request.headers.get('Origin');
  if (origin) {
    try {
      if (new URL(origin).host !== url.host) {
        return jsonResponse({ error: 'Cross-origin request blocked.' }, 403, isHttps);
      }
    } catch {
      return jsonResponse({ error: 'Invalid origin header.' }, 403, isHttps);
    }
  }

  return null;
}

export async function handleApiRequest(request, env, url) {
  const db = env.DB;
  const isHttps = url.protocol === 'https:';
  const method = request.method;
  const pathname = url.pathname;
  const disableRateLimit = env.DISABLE_RATE_LIMIT === 'true';

  const csrfBlock = verifyCsrf(request, url, isHttps);
  if (csrfBlock) return csrfBlock;

  // --- Healthcheck ---
  if (pathname === '/api/health' && method === 'GET') {
    try {
      await db.prepare('SELECT 1').first();
      return jsonResponse({ status: 'ok', timestamp: new Date().toISOString() }, 200, isHttps);
    } catch {
      return jsonResponse({ status: 'error', timestamp: new Date().toISOString() }, 503, isHttps);
    }
  }

  // --- Register ---
  if (pathname === '/api/auth/register' && method === 'POST') {
    if (env.ALLOW_REGISTRATION === 'false') {
      return jsonResponse({ error: 'Registration is disabled on this server.' }, 403, isHttps);
    }

    if (!disableRateLimit) {
      const rl = await checkAndIncrementRateLimit(db, `reg:${getClientIp(request)}`, REGISTER_LIMIT);
      if (!rl.allowed) {
        return jsonResponse(
          { error: 'Too many account creation attempts. Try again later.' },
          429,
          isHttps,
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }
    }

    const parsed = await readJsonBody(request);
    if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status, isHttps);
    const body = isPlainObject(parsed.data) ? parsed.data : {};

    const rawUsername = typeof body.username === 'string' ? body.username : '';
    const rawPassword = typeof body.password === 'string' ? body.password : '';
    const rawDisplayName = typeof body.displayName === 'string' ? body.displayName : '';
    const rawAvatar = typeof body.avatar === 'string' ? body.avatar : '';

    const username = rawUsername.trim();
    const displayName = sliceCodePoints(rawDisplayName.trim() || username, 40);
    const avatar = sliceCodePoints(rawAvatar.trim() || 'M', 4);

    if (!USERNAME_RE.test(username)) {
      return jsonResponse(
        { error: 'Username must be 3-24 characters (letters, numbers, _ or -).' },
        400,
        isHttps
      );
    }
    if (rawPassword.length < PASSWORD_MIN_LEN) {
      return jsonResponse(
        { error: `Password must be at least ${PASSWORD_MIN_LEN} characters.` },
        400,
        isHttps
      );
    }
    if (rawPassword.length > PASSWORD_MAX_LEN) {
      return jsonResponse(
        { error: `Password must be at most ${PASSWORD_MAX_LEN} characters.` },
        400,
        isHttps
      );
    }

    const userId = crypto.randomUUID();
    const now = new Date().toISOString();
    const passwordHash = await hashPassword(rawPassword);
    const initialState = JSON.stringify(createDefaultState());

    try {
      await db.batch([
        db
          .prepare(
            'INSERT INTO users (id, username, display_name, avatar, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(userId, username, displayName, avatar, passwordHash, now),
        db
          .prepare(
            'INSERT INTO user_states (user_id, state_json, version, updated_at) VALUES (?, ?, 1, ?)'
          )
          .bind(userId, initialState, now)
      ]);
    } catch (err) {
      const msg = String(err?.message || '');
      if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE' || msg.includes('UNIQUE constraint')) {
        return jsonResponse({ error: 'Username is already taken.' }, 409, isHttps);
      }
      throw err;
    }

    // Rotate out any prior session cookie when registering a new account in the same browser
    await deleteSession(db, getRawSessionToken(request));
    const token = await createSession(db, userId);

    return jsonResponse(
      { user: { id: userId, username, displayName, avatar } },
      201,
      isHttps,
      { 'Set-Cookie': makeSessionCookie(token, isHttps) }
    );
  }

  // --- Login ---
  if (pathname === '/api/auth/login' && method === 'POST') {
    const loginBucket = `login:${getClientIp(request)}`;
    if (!disableRateLimit) {
      const rl = await checkAndIncrementRateLimit(db, loginBucket, LOGIN_FAIL_LIMIT);
      if (!rl.allowed) {
        return jsonResponse(
          { error: 'Too many authentication attempts. Try again later.' },
          429,
          isHttps,
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }
    }

    const parsed = await readJsonBody(request);
    if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status, isHttps);
    const body = isPlainObject(parsed.data) ? parsed.data : {};

    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password || password.length > PASSWORD_MAX_LEN) {
      await verifyDummyPassword(password);
      return jsonResponse({ error: 'Invalid username or password.' }, 401, isHttps);
    }

    const user = await db
      .prepare('SELECT id, username, display_name AS displayName, avatar, password_hash FROM users WHERE username = ?')
      .bind(username)
      .first();

    if (!user) {
      await verifyDummyPassword(password);
      return jsonResponse({ error: 'Invalid username or password.' }, 401, isHttps);
    }

    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      return jsonResponse({ error: 'Invalid username or password.' }, 401, isHttps);
    }

    if (!disableRateLimit) {
      await clearRateLimit(db, loginBucket);
    }
    await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(Date.now()).run();
    await deleteSession(db, getRawSessionToken(request));
    const token = await createSession(db, user.id);

    return jsonResponse(
      {
        user: {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          avatar: user.avatar
        }
      },
      200,
      isHttps,
      { 'Set-Cookie': makeSessionCookie(token, isHttps) }
    );
  }

  // --- Logout ---
  if (pathname === '/api/auth/logout' && method === 'POST') {
    await deleteSession(db, getRawSessionToken(request));
    return jsonResponse({ ok: true }, 200, isHttps, { 'Set-Cookie': makeClearSessionCookie(isHttps) });
  }

  // --- Auth-protected Routes ---
  if (pathname === '/api/auth/me' && method === 'GET') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;
    return jsonResponse({ user: auth.user }, 200, isHttps);
  }

  if (pathname === '/api/state' && method === 'GET') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;

    const row = await db
      .prepare('SELECT state_json, version, updated_at FROM user_states WHERE user_id = ?')
      .bind(auth.user.id)
      .first();

    if (!row) {
      return jsonResponse({ state: createDefaultState(), version: 1, updatedAt: new Date().toISOString() }, 200, isHttps);
    }

    return jsonResponse(
      {
        state: JSON.parse(row.state_json),
        version: row.version,
        updatedAt: row.updated_at
      },
      200,
      isHttps
    );
  }

  if (pathname === '/api/state' && method === 'PUT') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;

    const parsed = await readJsonBody(request);
    if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status, isHttps);
    const { state: rawState, expectedVersion } = isPlainObject(parsed.data) ? parsed.data : {};

    const { state, error } = sanitizeIncomingState(rawState, makeShortId);
    if (error) return jsonResponse({ error }, 400, isHttps);

    if (expectedVersion !== undefined) {
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        return jsonResponse({ error: 'expectedVersion must be a positive integer.' }, 400, isHttps);
      }
    }

    const serialized = JSON.stringify(state);
    const now = new Date().toISOString();
    let nextVersion = 1;

    if (expectedVersion !== undefined) {
      const updateRes = await db
        .prepare(
          'UPDATE user_states SET state_json = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND version = ?'
        )
        .bind(serialized, now, auth.user.id, expectedVersion)
        .run();

      if (updateRes.meta?.changes === 1) {
        nextVersion = expectedVersion + 1;
      } else {
        const current = await db
          .prepare('SELECT state_json, version FROM user_states WHERE user_id = ?')
          .bind(auth.user.id)
          .first();

        if (current) {
          return jsonResponse(
            {
              error: 'VERSION_CONFLICT',
              serverVersion: current.version,
              serverState: JSON.parse(current.state_json)
            },
            409,
            isHttps
          );
        }

        const insertRes = await db
          .prepare('INSERT OR IGNORE INTO user_states (user_id, state_json, version, updated_at) VALUES (?, ?, 1, ?)')
          .bind(auth.user.id, serialized, now)
          .run();

        if (insertRes.meta?.changes === 1) {
          nextVersion = 1;
        } else {
          const raced = await db
            .prepare('SELECT state_json, version FROM user_states WHERE user_id = ?')
            .bind(auth.user.id)
            .first();
          return jsonResponse(
            {
              error: 'VERSION_CONFLICT',
              serverVersion: raced.version,
              serverState: JSON.parse(raced.state_json)
            },
            409,
            isHttps
          );
        }
      }
    } else {
      const batchRes = await db.batch([
        db
          .prepare(`
            INSERT INTO user_states (user_id, state_json, version, updated_at)
            VALUES (?, ?, 1, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              state_json = excluded.state_json,
              version = user_states.version + 1,
              updated_at = excluded.updated_at
          `)
          .bind(auth.user.id, serialized, now),
        db.prepare('SELECT version FROM user_states WHERE user_id = ?').bind(auth.user.id)
      ]);
      nextVersion = Number(batchRes[1]?.results?.[0]?.version || 1);
    }

    const latestBackup = await db
      .prepare('SELECT created_at FROM backups WHERE user_id = ? ORDER BY id DESC LIMIT 1')
      .bind(auth.user.id)
      .first();

    const shouldAutoBackup =
      !latestBackup || Date.now() - Date.parse(latestBackup.created_at) >= AUTO_BACKUP_INTERVAL_MS;

    if (shouldAutoBackup) {
      await db.batch(buildBackupBatch(db, auth.user.id, serialized, 'Auto snapshot', now));
    }

    return jsonResponse({ ok: true, version: nextVersion, updatedAt: now }, 200, isHttps);
  }

  if (pathname === '/api/backups' && method === 'GET') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;

    const res = await db
      .prepare(
        'SELECT id, label, created_at AS createdAt, length(state_json) AS bytes FROM backups WHERE user_id = ? ORDER BY id DESC'
      )
      .bind(auth.user.id)
      .all();

    return jsonResponse({ backups: res.results || [] }, 200, isHttps);
  }

  if (pathname === '/api/backups' && method === 'POST') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;

    const parsed = await readJsonBody(request);
    if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status, isHttps);
    const body = isPlainObject(parsed.data) ? parsed.data : {};

    const rawLabel = typeof body.label === 'string' ? body.label : '';
    const label = sliceCodePoints(rawLabel.trim() || 'Manual snapshot', 60);

    const current = await db
      .prepare('SELECT state_json FROM user_states WHERE user_id = ?')
      .bind(auth.user.id)
      .first();

    if (!current) {
      return jsonResponse({ error: 'No state available to back up.' }, 404, isHttps);
    }

    const now = new Date().toISOString();
    const batchRes = await db.batch(buildBackupBatch(db, auth.user.id, current.state_json, label, now));
    const id = Number(batchRes[0]?.meta?.last_row_id || 0);

    return jsonResponse({ backup: { id, label, createdAt: now } }, 201, isHttps);
  }

  const restoreMatch = pathname.match(/^\/api\/backups\/(\d+)\/restore$/);
  if (restoreMatch && method === 'POST') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;

    const backupId = Number(restoreMatch[1]);
    if (!Number.isInteger(backupId) || backupId <= 0) {
      return jsonResponse({ error: 'Invalid backup ID.' }, 400, isHttps);
    }

    // Strictly scoped by user_id so users cannot restore or probe other users' backups
    const target = await db
      .prepare('SELECT id, state_json FROM backups WHERE id = ? AND user_id = ?')
      .bind(backupId, auth.user.id)
      .first();

    if (!target) {
      return jsonResponse({ error: 'Backup not found.' }, 404, isHttps);
    }

    const current = await db
      .prepare('SELECT state_json, version FROM user_states WHERE user_id = ?')
      .bind(auth.user.id)
      .first();

    const now = new Date().toISOString();
    const statements = [];
    if (current) {
      statements.push(...buildBackupBatch(db, auth.user.id, current.state_json, 'Pre-restore safety snapshot', now));
    }
    statements.push(
      db
        .prepare(`
          INSERT INTO user_states (user_id, state_json, version, updated_at)
          VALUES (?, ?, 1, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            state_json = excluded.state_json,
            version = user_states.version + 1,
            updated_at = excluded.updated_at
        `)
        .bind(auth.user.id, target.state_json, now),
      db.prepare('SELECT version FROM user_states WHERE user_id = ?').bind(auth.user.id)
    );

    const batchRes = await db.batch(statements);
    const nextVersion = Number(batchRes[batchRes.length - 1]?.results?.[0]?.version || 1);

    return jsonResponse(
      { ok: true, state: JSON.parse(target.state_json), version: nextVersion, updatedAt: now },
      200,
      isHttps
    );
  }

  // Handle non-numeric backup IDs cleanly as 400
  if (/^\/api\/backups\/[^/]+\/restore$/.test(pathname) && method === 'POST') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;
    return jsonResponse({ error: 'Invalid backup ID.' }, 400, isHttps);
  }

  // --- iCal Feed Token Management (auth required) ---
  if (pathname === '/api/ical/status' && method === 'GET') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;

    const row = await db
      .prepare('SELECT created_at AS createdAt FROM ical_tokens WHERE user_id = ?')
      .bind(auth.user.id)
      .first();

    return jsonResponse(
      { enabled: Boolean(row), createdAt: row ? row.createdAt : null },
      200,
      isHttps
    );
  }

  if (pathname === '/api/ical/token' && method === 'POST') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;

    const rawToken = randomTokenHex();
    const tokenHash = await hashToken(rawToken);
    const createdAt = new Date().toISOString();

    await db
      .prepare(`
        INSERT INTO ical_tokens (user_id, token_hash, created_at)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          token_hash = excluded.token_hash,
          created_at = excluded.created_at
      `)
      .bind(auth.user.id, tokenHash, createdAt)
      .run();

    return jsonResponse(
      {
        token: rawToken,
        url: `${url.origin}/api/cal/${rawToken}.ics`,
        createdAt
      },
      201,
      isHttps
    );
  }

  if (pathname === '/api/ical/token' && method === 'DELETE') {
    const auth = await authenticateRequest(db, request, isHttps);
    if (auth.response) return auth.response;

    await db.prepare('DELETE FROM ical_tokens WHERE user_id = ?').bind(auth.user.id).run();
    return jsonResponse({ ok: true }, 200, isHttps);
  }

  // --- Public Token-Auth iCal Feed (NO cookies set/read) ---
  const icalMatch = pathname.match(/^\/api\/cal\/([^/]+)\.ics$/);
  if (icalMatch && method === 'GET') {
    const rawToken = icalMatch[1];
    if (!ICAL_TOKEN_RE.test(rawToken)) {
      return jsonResponse({ error: 'Not found.' }, 404, isHttps);
    }

    if (!disableRateLimit) {
      const rl = await checkAndIncrementRateLimit(db, `ical:${getClientIp(request)}`, ICAL_LIMIT);
      if (!rl.allowed) {
        return jsonResponse(
          { error: 'Too many calendar requests. Try again later.' },
          429,
          isHttps,
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }
    }

    const tokenHash = await hashToken(rawToken);
    const tokenRow = await db
      .prepare('SELECT user_id FROM ical_tokens WHERE token_hash = ?')
      .bind(tokenHash)
      .first();

    if (!tokenRow) {
      return jsonResponse({ error: 'Not found.' }, 404, isHttps);
    }

    const stateRow = await db
      .prepare('SELECT state_json FROM user_states WHERE user_id = ?')
      .bind(tokenRow.user_id)
      .first();

    if (!stateRow) {
      return jsonResponse({ error: 'Not found.' }, 404, isHttps);
    }

    const ics = generateIcalFeed(JSON.parse(stateRow.state_json));
    return new Response(ics, {
      status: 200,
      headers: {
        ...buildSecurityHeaders(isHttps),
        'Content-Type': 'text/calendar; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'inline; filename="ritualflow.ics"'
      }
    });
  }

  return jsonResponse({ error: 'Not found.' }, 404, isHttps);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isHttps = url.protocol === 'https:';

    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApiRequest(request, env, url);
      } catch (err) {
        console.error(
          JSON.stringify({
            message: 'unhandled api error',
            method: request.method,
            path: url.pathname,
            error: err instanceof Error ? err.message : String(err)
          })
        );
        return jsonResponse({ error: 'Internal server error.' }, 500, isHttps);
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not found.', { status: 404 });
  }
};
