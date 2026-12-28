import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { APP_ROOT, createBackupSnapshot, purgeExpiredSessions } from './db.js';
import {
  AUTO_BACKUP_INTERVAL_MS,
  createDefaultState,
  isPlainObject,
  sanitizeIncomingState,
  sliceCodePoints
} from '../shared/validation.js';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  getRawSessionToken,
  hashPassword,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  requireAuth,
  setSessionCookie,
  USERNAME_RE,
  verifyDummyPassword,
  verifyPassword
} from './auth.js';

export { createDefaultState };

const PUBLIC_DIR = path.resolve(APP_ROOT, 'public');
const makeShortId = (prefix) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function parseTrustProxy(val) {
  if (val === undefined || val === '') return 1;
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (/^\d+$/.test(val)) return Number(val);
  return val;
}

export function createApp(db) {
  const app = express();
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

  const stmts = {
    health: db.prepare('SELECT 1'),
    insertUser: db.prepare(
      'INSERT INTO users (id, username, display_name, avatar, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ),
    insertState: db.prepare(
      'INSERT INTO user_states (user_id, state_json, version, updated_at) VALUES (?, ?, 1, ?)'
    ),
    findUserByUsername: db.prepare(
      'SELECT id, username, display_name AS displayName, avatar, password_hash FROM users WHERE username = ?'
    ),
    getState: db.prepare(
      'SELECT state_json, version, updated_at FROM user_states WHERE user_id = ?'
    ),
    getStateForUpdate: db.prepare(
      'SELECT state_json, version FROM user_states WHERE user_id = ?'
    ),
    upsertState: db.prepare(`
      INSERT INTO user_states (user_id, state_json, version, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        state_json = excluded.state_json,
        version = excluded.version,
        updated_at = excluded.updated_at
    `),
    updateState: db.prepare(
      'UPDATE user_states SET state_json = ?, version = ?, updated_at = ? WHERE user_id = ?'
    ),
    latestBackup: db.prepare(
      'SELECT created_at FROM backups WHERE user_id = ? ORDER BY id DESC LIMIT 1'
    ),
    listBackups: db.prepare(
      'SELECT id, label, created_at AS createdAt, length(state_json) AS bytes FROM backups WHERE user_id = ? ORDER BY id DESC'
    ),
    getStateJson: db.prepare('SELECT state_json FROM user_states WHERE user_id = ?'),
    getBackupByIdForUser: db.prepare(
      'SELECT id, state_json FROM backups WHERE id = ? AND user_id = ?'
    )
  };

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          manifestSrc: ["'self'"],
          workerSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'none'"],
          // Only upgrade to HTTPS in production so local Wi-Fi HTTP stays working
          upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
        }
      }
    })
  );
  app.use(express.json({ limit: '2mb' }));

  // Never cache private API responses; block cross-site / cross-origin mutations (CSRF defense-in-depth)
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return res.status(403).json({ error: 'Cross-site request blocked.' });
      }
      const origin = req.headers.origin;
      if (origin) {
        try {
          if (new URL(origin).host !== req.get('host')) {
            return res.status(403).json({ error: 'Cross-origin request blocked.' });
          }
        } catch {
          return res.status(403).json({ error: 'Invalid origin header.' });
        }
      }
    }
    next();
  });

  const registerLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === 'test' ? 1000 : 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many account creation attempts. Try again later.' }
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === 'test' ? 1000 : 25,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Try again later.' }
  });

  // --- Healthcheck ---
  app.get('/api/health', (_req, res) => {
    try {
      stmts.health.get();
      return res.json({ status: 'ok', timestamp: new Date().toISOString() });
    } catch {
      return res.status(503).json({ status: 'error', timestamp: new Date().toISOString() });
    }
  });

  // --- Auth Routes ---
  app.post(
    '/api/auth/register',
    registerLimiter,
    asyncHandler(async (req, res) => {
      if (process.env.ALLOW_REGISTRATION === 'false') {
        return res.status(403).json({ error: 'Registration is disabled on this server.' });
      }

      const rawUsername = typeof req.body?.username === 'string' ? req.body.username : '';
      const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';
      const rawDisplayName = typeof req.body?.displayName === 'string' ? req.body.displayName : '';
      const rawAvatar = typeof req.body?.avatar === 'string' ? req.body.avatar : '';

      const username = rawUsername.trim();
      const displayName = sliceCodePoints(rawDisplayName.trim() || username, 40);
      const avatar = sliceCodePoints(rawAvatar.trim() || '🎓', 4);

      if (!USERNAME_RE.test(username)) {
        return res.status(400).json({ error: 'Username must be 3-24 characters (letters, numbers, _ or -).' });
      }
      if (rawPassword.length < PASSWORD_MIN_LEN) {
        return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LEN} characters.` });
      }
      if (rawPassword.length > PASSWORD_MAX_LEN) {
        return res.status(400).json({ error: `Password must be at most ${PASSWORD_MAX_LEN} characters.` });
      }

      const userId = crypto.randomUUID();
      const now = new Date().toISOString();
      const passwordHash = await hashPassword(rawPassword);
      const initialState = JSON.stringify(createDefaultState());

      try {
        db.transaction(() => {
          stmts.insertUser.run(userId, username, displayName, avatar, passwordHash, now);
          stmts.insertState.run(userId, initialState, now);
        })();
      } catch (err) {
        if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
          return res.status(409).json({ error: 'Username is already taken.' });
        }
        throw err;
      }

      // Rotate out any prior session cookie when a new account registers on the same browser
      deleteSession(db, getRawSessionToken(req));
      const token = createSession(db, userId);
      setSessionCookie(res, token);

      return res.status(201).json({
        user: { id: userId, username, displayName, avatar }
      });
    })
  );

  app.post(
    '/api/auth/login',
    loginLimiter,
    asyncHandler(async (req, res) => {
      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!username || !password || password.length > PASSWORD_MAX_LEN) {
        await verifyDummyPassword(password);
        return res.status(401).json({ error: 'Invalid username or password.' });
      }

      const user = stmts.findUserByUsername.get(username);

      if (!user) {
        await verifyDummyPassword(password);
        return res.status(401).json({ error: 'Invalid username or password.' });
      }

      const ok = await verifyPassword(password, user.password_hash);
      if (!ok) {
        return res.status(401).json({ error: 'Invalid username or password.' });
      }

      purgeExpiredSessions(db);
      // Rotate out any prior session cookie when switching accounts on the same browser
      deleteSession(db, getRawSessionToken(req));
      const token = createSession(db, user.id);
      setSessionCookie(res, token);

      return res.json({
        user: {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          avatar: user.avatar
        }
      });
    })
  );

  app.post('/api/auth/logout', (req, res) => {
    deleteSession(db, getRawSessionToken(req));
    clearSessionCookie(res);
    return res.json({ ok: true });
  });

  const auth = requireAuth(db);

  app.get('/api/auth/me', auth, (req, res) => {
    res.json({ user: req.user });
  });

  // --- Strictly Isolated User State Routes ---
  app.get('/api/state', auth, (req, res) => {
    const row = stmts.getState.get(req.user.id);

    if (!row) {
      return res.json({ state: createDefaultState(), version: 1, updatedAt: new Date().toISOString() });
    }

    return res.json({
      state: JSON.parse(row.state_json),
      version: row.version,
      updatedAt: row.updated_at
    });
  });

  app.put('/api/state', auth, (req, res) => {
    const { state: rawState, expectedVersion } = isPlainObject(req.body) ? req.body : {};
    const { state, error } = sanitizeIncomingState(rawState, makeShortId);
    if (error) {
      return res.status(400).json({ error });
    }

    if (expectedVersion !== undefined) {
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        return res.status(400).json({ error: 'expectedVersion must be a positive integer.' });
      }
    }

    const serialized = JSON.stringify(state);
    const now = new Date().toISOString();

    const result = db.transaction(() => {
      const current = stmts.getStateForUpdate.get(req.user.id);

      if (current && expectedVersion !== undefined && expectedVersion !== current.version) {
        return {
          conflict: true,
          serverVersion: current.version,
          serverState: JSON.parse(current.state_json)
        };
      }

      const nextVersion = current ? current.version + 1 : 1;
      stmts.upsertState.run(req.user.id, serialized, nextVersion, now);

      const latestBackup = stmts.latestBackup.get(req.user.id);

      const shouldAutoBackup =
        !latestBackup || Date.now() - Date.parse(latestBackup.created_at) >= AUTO_BACKUP_INTERVAL_MS;

      if (shouldAutoBackup) {
        createBackupSnapshot(db, req.user.id, serialized, 'Auto snapshot');
      }

      return { conflict: false, version: nextVersion, updatedAt: now };
    })();

    if (result.conflict) {
      return res.status(409).json({
        error: 'VERSION_CONFLICT',
        serverVersion: result.serverVersion,
        serverState: result.serverState
      });
    }

    return res.json({ ok: true, version: result.version, updatedAt: result.updatedAt });
  });

  // --- Strictly Isolated Time-Machine Backup Routes ---
  app.get('/api/backups', auth, (req, res) => {
    const rows = stmts.listBackups.all(req.user.id);
    return res.json({ backups: rows });
  });

  app.post('/api/backups', auth, (req, res) => {
    const rawLabel = typeof req.body?.label === 'string' ? req.body.label : '';
    const label = sliceCodePoints(rawLabel.trim() || 'Manual snapshot', 60);
    const current = stmts.getStateJson.get(req.user.id);

    if (!current) {
      return res.status(404).json({ error: 'No state available to back up.' });
    }

    const snapshot = createBackupSnapshot(db, req.user.id, current.state_json, label);
    return res.status(201).json({ backup: snapshot });
  });

  app.post('/api/backups/:id/restore', auth, (req, res) => {
    const backupId = Number(req.params.id);
    if (!Number.isInteger(backupId) || backupId <= 0) {
      return res.status(400).json({ error: 'Invalid backup ID.' });
    }

    const restored = db.transaction(() => {
      // Strictly scoped by user_id so users cannot restore or probe other users' backups
      const target = stmts.getBackupByIdForUser.get(backupId, req.user.id);

      if (!target) return null;

      const current = stmts.getStateForUpdate.get(req.user.id);

      if (current) {
        createBackupSnapshot(db, req.user.id, current.state_json, 'Pre-restore safety snapshot');
      }

      const nextVersion = current ? current.version + 1 : 1;
      const now = new Date().toISOString();

      stmts.updateState.run(target.state_json, nextVersion, now, req.user.id);

      return { state: JSON.parse(target.state_json), version: nextVersion, updatedAt: now };
    })();

    if (!restored) {
      return res.status(404).json({ error: 'Backup not found.' });
    }

    return res.json({ ok: true, ...restored });
  });

  // Unknown API routes return JSON 404 instead of HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Serve frontend from /public with revalidation headers to prevent version skew on deploy
  app.use(
    express.static(PUBLIC_DIR, {
      dotfiles: 'ignore',
      setHeaders(res, filePath) {
        if (
          filePath.endsWith('sw.js') ||
          filePath.endsWith('manifest.json') ||
          filePath.endsWith('.html') ||
          filePath.endsWith('.js') ||
          filePath.endsWith('.css')
        ) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      }
    })
  );

  // JSON error handler so malformed bodies / unexpected errors never return HTML stack traces
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON payload.' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Payload too large (max 2MB).' });
    }
    console.error(`[${req.method} ${req.path}]`, err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}