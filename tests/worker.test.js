import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import worker from '../worker/index.js';

/**
 * Minimal D1-compatible adapter backed by in-memory SQLite so we can test the
 * Cloudflare Worker end-to-end without needing outbound network or wrangler.
 */
function createD1Adapter(sqlite) {
  function makeBound(sql, params = []) {
    return {
      bind(...nextParams) {
        return makeBound(sql, nextParams);
      },
      async first() {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...params);
        return row === undefined ? null : row;
      },
      async all() {
        const stmt = sqlite.prepare(sql);
        return { results: stmt.all(...params) };
      },
      async run() {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...params);
        return {
          meta: {
            changes: info.changes,
            last_row_id: Number(info.lastInsertRowid)
          }
        };
      }
    };
  }

  return {
    prepare(sql) {
      return makeBound(sql);
    },
    async batch(statements) {
      const tx = sqlite.transaction((stmts) => {
        const out = [];
        for (const s of stmts) {
          const isSelect = /^\s*SELECT\b/i.test(s._sql);
          const stmt = sqlite.prepare(s._sql);
          if (isSelect) {
            out.push({ results: stmt.all(...s._params) });
          } else {
            const info = stmt.run(...s._params);
            out.push({
              meta: {
                changes: info.changes,
                last_row_id: Number(info.lastInsertRowid)
              }
            });
          }
        }
        return out;
      });
      return tx(statements);
    }
  };
}

// Wrap makeBound so batch() can inspect _sql and _params cleanly
function createTestableD1(sqlite) {
  function makeStmt(sql, params = []) {
    return {
      _sql: sql,
      _params: params,
      bind(...nextParams) {
        return makeStmt(sql, nextParams);
      },
      async first() {
        const row = sqlite.prepare(sql).get(...params);
        return row === undefined ? null : row;
      },
      async all() {
        return { results: sqlite.prepare(sql).all(...params) };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return { meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } };
      }
    };
  }
  const adapter = createD1Adapter(sqlite);
  adapter.prepare = (sql) => makeStmt(sql);
  return adapter;
}

let sqlite;
let env;

async function call(pathname, { method = 'GET', cookie, body, headers = {}, origin, envOverride } = {}) {
  const reqHeaders = new Headers(headers);
  if (cookie) reqHeaders.set('Cookie', cookie);
  if (origin) reqHeaders.set('Origin', origin);
  if (body !== undefined && !reqHeaders.has('Content-Type')) {
    reqHeaders.set('Content-Type', 'application/json');
  }
  const req = new Request(`https://ritualflow.example${pathname}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
  const res = await worker.fetch(req, envOverride ? { ...env, ...envOverride } : env);
  const data = await res.json();
  return { status: res.status, headers: res.headers, data };
}

function extractCookie(res) {
  const header = res.headers.get('set-cookie');
  assert.ok(header, 'Expected Set-Cookie header');
  assert.match(header, /HttpOnly/i);
  assert.match(header, /Secure/i);
  assert.match(header, /SameSite=Lax/i);
  return header.split(';')[0];
}

before(() => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const migrationSql = fs.readFileSync(path.resolve('migrations/0001_init.sql'), 'utf8');
  sqlite.exec(migrationSql);
  env = {
    DB: createTestableD1(sqlite),
    ALLOW_REGISTRATION: 'true',
    DISABLE_RATE_LIMIT: 'false',
    ASSETS: {
      fetch: async () => new Response('asset-ok', { status: 200 })
    }
  };
});

after(() => {
  sqlite.close();
});

describe('Cloudflare Worker + D1 Backend', () => {
  let cookieA;
  let cookieB;
  let backupAId;

  it('reports DB health and returns security + no-store headers', async () => {
    const res = await call('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy') || '', /script-src 'self'/);
  });

  it('registers users with PBKDF2 Web Crypto hashes and isolates profiles', async () => {
    const regA = await call('/api/auth/register', {
      method: 'POST',
      body: { username: 'alice', password: 'strong-password-123', displayName: 'Alice' }
    });
    assert.equal(regA.status, 201);
    cookieA = extractCookie(regA);

    const stored = sqlite.prepare('SELECT password_hash FROM users WHERE username = ?').get('alice');
    assert.match(stored.password_hash, /^pbkdf2\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);

    const dup = await call('/api/auth/register', {
      method: 'POST',
      body: { username: 'ALICE', password: 'another-password-123' }
    });
    assert.equal(dup.status, 409);

    const regB = await call('/api/auth/register', {
      method: 'POST',
      body: { username: 'bob', password: 'bobs-strong-password' }
    });
    assert.equal(regB.status, 201);
    cookieB = extractCookie(regB);

    // Save Alice state & verify optimistic concurrency conflict
    const save1 = await call('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: {
        expectedVersion: 1,
        state: {
          habits: [{ id: 'ha1', name: 'Alice Focus', color: 'bad;x:y', logs: { '2026-12-28': 1, 'bad-key': 1 } }],
          calendarGoals: [{ id: 'ga1', title: 'Alice Goal', date: '2026-12-28' }]
        }
      }
    });
    assert.equal(save1.status, 200);
    assert.equal(save1.data.version, 2);

    const stale = await call('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: { expectedVersion: 1, state: { habits: [] } }
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'VERSION_CONFLICT');
    assert.equal(stale.data.serverVersion, 2);

    // Sanitization verified
    const aliceState = await call('/api/state', { cookie: cookieA });
    assert.equal(aliceState.data.state.habits[0].color, '#22c55e');
    assert.deepEqual(Object.keys(aliceState.data.state.habits[0].logs), ['2026-12-28']);

    // Bob cannot see Alice's data or backups
    const bobState = await call('/api/state', { cookie: cookieB });
    assert.deepEqual(bobState.data.state.habits, []);

    const snapA = await call('/api/backups', {
      method: 'POST',
      cookie: cookieA,
      body: { label: 'Alice snapshot' }
    });
    assert.equal(snapA.status, 201);
    backupAId = snapA.data.backup.id;

    const bobRestore = await call(`/api/backups/${backupAId}/restore`, {
      method: 'POST',
      cookie: cookieB
    });
    assert.equal(bobRestore.status, 404);
  });

  it('restores a backup atomically and saves a pre-restore safety snapshot', async () => {
    await call('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: { expectedVersion: 2, state: { habits: [], calendarGoals: [] } }
    });

    const restore = await call(`/api/backups/${backupAId}/restore`, {
      method: 'POST',
      cookie: cookieA
    });
    assert.equal(restore.status, 200);
    assert.equal(restore.data.state.habits[0].name, 'Alice Focus');
    assert.equal(restore.data.version, 4);

    const list = await call('/api/backups', { cookie: cookieA });
    assert.ok(list.data.backups.some((b) => b.label === 'Pre-restore safety snapshot'));
  });

  it('blocks CSRF, bad JSON, oversized payloads, invalid backup IDs, and rotates sessions', async () => {
    const crossSite = await call('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      headers: { 'Sec-Fetch-Site': 'cross-site' },
      body: { state: { habits: [] } }
    });
    assert.equal(crossSite.status, 403);

    const foreignOrigin = await call('/api/auth/logout', {
      method: 'POST',
      origin: 'https://evil.example'
    });
    assert.equal(foreignOrigin.status, 403);

    const badJson = await call('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json'
    });
    assert.equal(badJson.status, 400);

    const tooBig = await call('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: 'x'.repeat(2 * 1024 * 1024 + 5)
    });
    assert.equal(tooBig.status, 413);

    const badId = await call('/api/backups/abc/restore', {
      method: 'POST',
      cookie: cookieA
    });
    assert.equal(badId.status, 400);

    const blockedReg = await call('/api/auth/register', {
      method: 'POST',
      body: { username: 'nope', password: 'strong-password-123' },
      envOverride: { ALLOW_REGISTRATION: 'false' }
    });
    assert.equal(blockedReg.status, 403);

    // Switching from Alice's cookie to Bob rotates out Alice's old session
    const switchRes = await call('/api/auth/login', {
      method: 'POST',
      cookie: cookieA,
      body: { username: 'bob', password: 'bobs-strong-password' }
    });
    assert.equal(switchRes.status, 200);
    const oldAliceCheck = await call('/api/auth/me', { cookie: cookieA });
    assert.equal(oldAliceCheck.status, 401);

    const newBobCookie = extractCookie(switchRes);
    const logoutRes = await call('/api/auth/logout', { method: 'POST', cookie: newBobCookie });
    assert.equal(logoutRes.status, 200);
    assert.equal((await call('/api/state', { cookie: newBobCookie })).status, 401);
  });

  it('sanitizes diaryNotes and optional HH:MM time fields', async () => {
    const reg = await call('/api/auth/register', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.55' },
      body: { username: 'diary_tester', password: 'strong-password-123' }
    });
    assert.equal(reg.status, 201);
    const cookie = extractCookie(reg);

    const badNotes = await call('/api/state', {
      method: 'PUT',
      cookie,
      body: { expectedVersion: 1, state: { diaryNotes: 'not-an-array' } }
    });
    assert.equal(badNotes.status, 400);

    const save = await call('/api/state', {
      method: 'PUT',
      cookie,
      body: {
        expectedVersion: 1,
        state: {
          habits: [
            { id: 'ht1', name: 'Timed Habit', time: '09:30' },
            { id: 'ht2', name: 'Bad Time', time: '25:99' }
          ],
          calendarGoals: [
            { id: 'gt1', title: 'Timed Goal', date: '2026-12-29', time: '14:15' },
            { id: 'gt2', title: 'Bad Goal Time', date: '2026-12-29', time: '9am' }
          ],
          diaryNotes: [
            { id: 'n1', date: '2026-12-29', title: '  Good note  ', body: 'Kept cleanly' },
            { id: 'n2', date: 'invalid-date', title: 'X'.repeat(120), body: 'Trimmed title' }
          ]
        }
      }
    });
    assert.equal(save.status, 200);

    const loaded = await call('/api/state', { cookie });
    assert.equal(loaded.data.state.habits[0].time, '09:30');
    assert.equal(loaded.data.state.habits[1].time, '');
    assert.equal(loaded.data.state.calendarGoals[0].time, '14:15');
    assert.equal(loaded.data.state.calendarGoals[1].time, '');
    assert.equal(loaded.data.state.diaryNotes.length, 2);
    assert.equal(loaded.data.state.diaryNotes[0].title, 'Good note');
    assert.match(loaded.data.state.diaryNotes[1].date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(loaded.data.state.diaryNotes[1].title.length, 80);
  });

  it('enforces D1-backed registration rate limits', async () => {
    let lastStatus = 0;
    for (let i = 0; i < 12; i++) {
      const res = await call('/api/auth/register', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '203.0.113.9' },
        body: { username: `rl_user_${i}`, password: 'strong-password-123' }
      });
      lastStatus = res.status;
      if (lastStatus === 429) break;
    }
    assert.equal(lastStatus, 429);
  });
});
