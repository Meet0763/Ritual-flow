import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../server/db.js';
import { createApp } from '../server/app.js';

let db;
let server;
let baseUrl;

function extractCookie(res) {
  const header = res.headers.get('set-cookie');
  assert.ok(header, 'Expected Set-Cookie header');
  assert.match(header, /HttpOnly/i);
  return header.split(';')[0];
}

async function api(pathname, { method = 'GET', cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  return { status: res.status, headers: res.headers, data };
}

before(async () => {
  db = initDb(':memory:');
  const app = createApp(db);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

describe('RitualFlow Hardened Backend', () => {
  let cookieA;
  let cookieB;
  let backupAId;

  it('rejects unauthenticated access to protected endpoints', async () => {
    const res = await api('/api/state');
    assert.equal(res.status, 401);
  });

  it('registers User A with salted scrypt hash and HttpOnly session cookie', async () => {
    const res = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'alex', password: 'strong-password-123', displayName: 'Alex' }
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.user.username, 'alex');
    cookieA = extractCookie(res);
  });

  it('saves User A state and rejects stale writes with 409 VERSION_CONFLICT', async () => {
    const save1 = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: {
        expectedVersion: 1,
        state: { habits: [{ id: 'h1', name: '60m Deep Focus Session' }], calendarGoals: [] }
      }
    });
    assert.equal(save1.status, 200);
    assert.equal(save1.data.version, 2);

    const staleSave = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: {
        expectedVersion: 1,
        state: { habits: [{ id: 'stale', name: 'Stale overwrite' }], calendarGoals: [] }
      }
    });
    assert.equal(staleSave.status, 409);
    assert.equal(staleSave.data.error, 'VERSION_CONFLICT');
    assert.equal(staleSave.data.serverVersion, 2);
  });

  it('enforces strict data privacy between User A and User B', async () => {
    const regB = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'teammate', password: 'another-strong-password' }
    });
    assert.equal(regB.status, 201);
    cookieB = extractCookie(regB);

    const stateB = await api('/api/state', { cookie: cookieB });
    assert.equal(stateB.status, 200);
    assert.deepEqual(stateB.data.state.habits, []);

    const snapA = await api('/api/backups', {
      method: 'POST',
      cookie: cookieA,
      body: { label: 'Before exam week' }
    });
    assert.equal(snapA.status, 201);
    backupAId = snapA.data.backup.id;

    // User B cannot see or restore User A's backup
    const backupsB = await api('/api/backups', { cookie: cookieB });
    assert.equal(backupsB.data.backups.length, 0);

    const crossRestore = await api(`/api/backups/${backupAId}/restore`, {
      method: 'POST',
      cookie: cookieB
    });
    assert.equal(crossRestore.status, 404);
  });

  it('restores a backup cleanly and saves a pre-restore safety snapshot', async () => {
    await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: { expectedVersion: 2, state: { habits: [], calendarGoals: [] } }
    });

    const restore = await api(`/api/backups/${backupAId}/restore`, {
      method: 'POST',
      cookie: cookieA
    });
    assert.equal(restore.status, 200);
    assert.equal(restore.data.state.habits[0].name, '60m Deep Focus Session');

    const list = await api('/api/backups', { cookie: cookieA });
    assert.ok(list.data.backups.some((b) => b.label === 'Pre-restore safety snapshot'));
  });

  it('serves strict CSP headers and no-cache headers on the service worker and assets', async () => {
    const res = await fetch(`${baseUrl}/sw.js`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('cache-control'), 'no-cache');
  });

  it('reports DB liveness from /api/health', async () => {
    const res = await api('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
  });

  it('returns JSON errors for unknown API routes, malformed cookies, and invalid JSON', async () => {
    const missing = await api('/api/does-not-exist');
    assert.equal(missing.status, 404);
    assert.equal(missing.data.error, 'Not found.');

    const badCookieRes = await fetch(`${baseUrl}/api/state`, {
      headers: { Cookie: 'rf_session=%E0%A4%A' }
    });
    assert.equal(badCookieRes.status, 401);

    const badJsonRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json'
    });
    assert.equal(badJsonRes.status, 400);
    const badJson = await badJsonRes.json();
    assert.equal(badJson.error, 'Invalid JSON payload.');
  });

  it('enforces password upper bound and validates/sanitizes state payloads', async () => {
    const tooLong = 'x'.repeat(200);
    const regRes = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'longpwuser', password: tooLong }
    });
    assert.equal(regRes.status, 400);

    const badState = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: { state: { habits: 'not-an-array' } }
    });
    assert.equal(badState.status, 400);

    const badVersion = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: { expectedVersion: 'abc', state: { habits: [] } }
    });
    assert.equal(badVersion.status, 400);

    const sanitizePayload = JSON.parse(
      '{"state":{"__proto__":{"polluted":true},"habits":[{"id":"h2","name":"Read","color":"red;position:fixed","dailyTarget":0,"weeklyGoal":99,"logs":{"2026-12-01":1}}],"calendarGoals":[]}}'
    );
    const saved = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: sanitizePayload
    });
    assert.equal(saved.status, 200);

    const loaded = await api('/api/state', { cookie: cookieA });
    assert.equal(loaded.status, 200);
    assert.equal(loaded.data.state.habits[0].color, '#22c55e');
    assert.equal(loaded.data.state.habits[0].dailyTarget, 1);
    assert.equal(loaded.data.state.habits[0].weeklyGoal, 7);
    assert.equal(({}).polluted, undefined);
  });

  it('can lock down open registration via ALLOW_REGISTRATION=false', async () => {
    const prev = process.env.ALLOW_REGISTRATION;
    process.env.ALLOW_REGISTRATION = 'false';
    try {
      const res = await api('/api/auth/register', {
        method: 'POST',
        body: { username: 'blockeduser', password: 'strong-password-123' }
      });
      assert.equal(res.status, 403);
    } finally {
      if (prev === undefined) delete process.env.ALLOW_REGISTRATION;
      else process.env.ALLOW_REGISTRATION = prev;
    }
  });

  it('isolates profiles completely, rotates sessions on account switch, and invalidates on logout', async () => {
    const regC = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'user_charlie', password: 'charlie-password-123', displayName: 'Charlie' }
    });
    assert.equal(regC.status, 201);
    const cookieC = extractCookie(regC);

    const meC = await api('/api/auth/me', { cookie: cookieC });
    assert.equal(meC.status, 200);
    assert.equal(meC.data.user.username, 'user_charlie');

    // Charlie's state updates do not leak into User A or User B
    const saveC = await api('/api/state', {
      method: 'PUT',
      cookie: cookieC,
      body: {
        expectedVersion: 1,
        state: {
          habits: [{ id: 'hc1', name: 'Charlie Habit', logs: { '2026-12-28': 1 } }],
          calendarGoals: [{ id: 'gc1', title: 'Charlie Goal', date: '2026-12-28' }]
        }
      }
    });
    assert.equal(saveC.status, 200);

    const stateA = await api('/api/state', { cookie: cookieA });
    assert.ok(!stateA.data.state.habits.some((h) => h.id === 'hc1'));
    assert.ok(!stateA.data.state.calendarGoals.some((g) => g.id === 'gc1'));

    // Duplicate registration (case-insensitive) fails with 409
    const dup = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'USER_CHARLIE', password: 'another-password-123' }
    });
    assert.equal(dup.status, 409);

    // Logging in as teammate using Charlie's cookie rotates and invalidates Charlie's old token
    const switchLogin = await api('/api/auth/login', {
      method: 'POST',
      cookie: cookieC,
      body: { username: 'teammate', password: 'another-strong-password' }
    });
    assert.equal(switchLogin.status, 200);
    const rotatedCookie = extractCookie(switchLogin);
    const oldCharlieCheck = await api('/api/auth/me', { cookie: cookieC });
    assert.equal(oldCharlieCheck.status, 401);

    // Logout immediately invalidates the active session token server-side
    const logoutRes = await api('/api/auth/logout', { method: 'POST', cookie: rotatedCookie });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await api('/api/state', { cookie: rotatedCookie });
    assert.equal(afterLogout.status, 401);
  });

  it('blocks CSRF cross-site/cross-origin mutations, disables API caching, and blocks path traversal', async () => {
    const crossSiteRes = await fetch(`${baseUrl}/api/state`, {
      method: 'PUT',
      headers: {
        Cookie: cookieA,
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site'
      },
      body: JSON.stringify({ state: { habits: [] } })
    });
    assert.equal(crossSiteRes.status, 403);

    const crossOriginRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' }
    });
    assert.equal(crossOriginRes.status, 403);

    const stateRes = await api('/api/state', { cookie: cookieA });
    assert.equal(stateRes.headers.get('cache-control'), 'no-store');

    for (const probe of ['/../server/db.js', '/../data/ritualflow.db', '/.env', '/%2e%2e/server/auth.js']) {
      const res = await fetch(`${baseUrl}${probe}`);
      assert.equal(res.status, 404, `Expected 404 for ${probe}`);
    }
  });

  it('strips malicious log date keys and normalizes invalid settings/IDs', async () => {
    const xssState = {
      habits: [
        {
          id: 'h'.repeat(120),
          name: '<img src=x onerror=alert(1)>',
          color: '#22c55e',
          dailyTarget: 1,
          weeklyGoal: 6,
          logs: {
            '2026-12-28': 1,
            '" onclick="alert(1)': 1,
            'not-a-date': 1
          }
        }
      ],
      calendarGoals: [
        {
          id: 'g1',
          title: '<script>alert(1)</script>',
          date: 'bad-date',
          notes: 'javascript:alert(1)'
        }
      ],
      settings: { pomoPreset: '999/0/0', autoStartBreak: 'yes' }
    };

    const saveRes = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: { state: xssState }
    });
    assert.equal(saveRes.status, 200);

    const loaded = await api('/api/state', { cookie: cookieA });
    const h = loaded.data.state.habits[0];
    assert.ok(h.id.length <= 64);
    assert.deepEqual(Object.keys(h.logs), ['2026-12-28']);
    assert.match(loaded.data.state.calendarGoals[0].date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(loaded.data.state.settings.pomoPreset, '50/10/20');
    assert.equal(loaded.data.state.settings.autoStartBreak, true);
  });

  it('supports extended state validation and iCal token create/rotate/revoke/isolation (Express parity)', async () => {
    assert.equal((await api('/api/ical/status')).status, 401);
    assert.equal((await api('/api/ical/token', { method: 'POST' })).status, 401);
    assert.equal((await api('/api/ical/token', { method: 'DELETE' })).status, 401);

    const crossOrigin = await fetch(`${baseUrl}/api/ical/token`, {
      method: 'POST',
      headers: { Cookie: cookieA, Origin: 'https://evil.example' }
    });
    assert.equal(crossOrigin.status, 403);

    const badCheckIns = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: { state: { checkIns: [] } }
    });
    assert.equal(badCheckIns.status, 400);

    const badSessions = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: { state: { focusSessions: 'not-an-array' } }
    });
    assert.equal(badSessions.status, 400);

    const today = new Date().toISOString().slice(0, 10);
    const saveA = await api('/api/state', {
      method: 'PUT',
      cookie: cookieA,
      body: {
        state: {
          habits: [{ id: 'ea_h1', name: 'Express Run', time: '06:30', daysOfWeek: [1, 3, 5], sortOrder: 1 }],
          calendarGoals: [
            {
              id: 'ea_g1',
              title: 'Express Public Goal',
              date: today,
              time: '11:00',
              recurrence: 'daily',
              priority: true,
              ritualDate: today,
              subtasks: [{ id: 's1', title: 'Draft', done: true }],
              notes: 'EXPRESS_SECRET_NOTE'
            }
          ],
          diaryNotes: [{ id: 'd1', date: today, title: 'EXPRESS_DIARY', body: 'SECRET_DIARY' }],
          checkIns: { [today]: { mood: 5, energy: 4, note: 'SECRET_MOOD', mode: 'evening' } },
          focusSessions: [{ id: 'f1', date: today, minutes: 45, distractions: 0, note: 'SECRET_FOCUS' }],
          settings: { pomoAutoCompleteGoal: true, pomoNotify: false, statsRangeDays: 365, remindersEnabled: true }
        }
      }
    });
    assert.equal(saveA.status, 200);

    // Ensure User B has distinct data (re-login teammate because prior test logged out)
    const loginB = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'teammate', password: 'another-strong-password' }
    });
    assert.equal(loginB.status, 200);
    const activeCookieB = extractCookie(loginB);
    await api('/api/state', {
      method: 'PUT',
      cookie: activeCookieB,
      body: { state: { calendarGoals: [{ id: 'eb_g1', title: 'Teammate Only Goal', date: today }] } }
    });

    const st0 = await api('/api/ical/status', { cookie: cookieA });
    assert.deepEqual(st0.data, { enabled: false, createdAt: null });

    const created = await api('/api/ical/token', { method: 'POST', cookie: cookieA });
    assert.equal(created.status, 201);
    assert.match(created.data.token, /^[0-9a-f]{64}$/);
    assert.equal(created.data.url, `${baseUrl}/api/cal/${created.data.token}.ics`);

    const st1 = await api('/api/ical/status', { cookie: cookieA });
    assert.equal(st1.data.enabled, true);
    assert.equal(st1.data.createdAt, created.data.createdAt);
    assert.equal('token' in st1.data, false);

    // Invalid tokens return 404
    assert.equal((await fetch(`${baseUrl}/api/cal/invalid.ics`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/cal/${'F'.repeat(64)}.ics`)).status, 404);

    // Valid feed headers, content, privacy & isolation
    const feedRes = await fetch(`${baseUrl}/api/cal/${created.data.token}.ics`);
    assert.equal(feedRes.status, 200);
    assert.equal(feedRes.headers.get('content-type'), 'text/calendar; charset=utf-8');
    assert.equal(feedRes.headers.get('cache-control'), 'no-store');
    assert.equal(feedRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(feedRes.headers.get('content-disposition'), 'inline; filename="ritualflow.ics"');
    assert.equal(feedRes.headers.get('set-cookie'), null);

    const ics = await feedRes.text();
    assert.ok(ics.includes('SUMMARY:Express Public Goal\r\n'));
    assert.ok(ics.includes('SUMMARY:Express Run\r\n'));
    for (const secret of [
      'Teammate Only Goal',
      'EXPRESS_SECRET_NOTE',
      'EXPRESS_DIARY',
      'SECRET_DIARY',
      'SECRET_MOOD',
      'SECRET_FOCUS',
      'alex'
    ]) {
      assert.equal(ics.includes(secret), false, `Feed leaked: ${secret}`);
    }

    const tokenB = (await api('/api/ical/token', { method: 'POST', cookie: activeCookieB })).data.token;
    const feedB = await (await fetch(`${baseUrl}/api/cal/${tokenB}.ics`)).text();
    assert.ok(feedB.includes('Teammate Only Goal'));
    assert.equal(feedB.includes('Express Public Goal'), false);

    // Rotation invalidates old token
    const rotated = await api('/api/ical/token', { method: 'POST', cookie: cookieA });
    assert.equal(rotated.status, 201);
    assert.equal((await fetch(`${baseUrl}/api/cal/${created.data.token}.ics`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/cal/${rotated.data.token}.ics`)).status, 200);

    // Revoke disables feed
    const revoked = await api('/api/ical/token', { method: 'DELETE', cookie: cookieA });
    assert.equal(revoked.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/cal/${rotated.data.token}.ics`)).status, 404);
    assert.deepEqual((await api('/api/ical/status', { cookie: cookieA })).data, {
      enabled: false,
      createdAt: null
    });
  });
});