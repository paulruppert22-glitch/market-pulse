import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'yahoo');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-accounts-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const legacyState = {
  watchlist: ['LEGACY'],
  alerts: [{ id: 'old-alert', symbol: 'LEGACY', type: 'price_above', value: 10, active: true }],
  notifications: [],
  pushSubscriptions: [],
};
fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify(legacyState, null, 2), 'utf8');

const state = await import('../server/state.js');
const auth = await import('../server/auth.js');
const { app } = await import('../server/index.js');
const alerts = await import('../server/alerts.js');

const originalFetch = globalThis.fetch;
const chart1d = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'chart-aapl-1d.json'), 'utf8'));
const chart1y = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'chart-aapl-1y.json'), 'utf8'));

function installYahooFixture() {
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (
      (url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com') &&
      /^\/v8\/finance\/chart\/[^/]+$/.test(url.pathname)
    ) {
      const match = url.pathname.match(/^\/v8\/finance\/chart\/([^/]+)$/);
      const symbol = decodeURIComponent(match[1]).toUpperCase();
      const range = url.searchParams.get('range') || '1d';
      const doc = structuredClone(range === '1y' ? chart1y : chart1d);
      const meta = doc.chart.result[0].meta;
      meta.symbol = symbol;
      meta.longName = `${symbol} Test Company`;
      meta.shortName = `${symbol} Test Company`;
      return new Response(JSON.stringify(doc), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com') {
      return new Response(JSON.stringify({ finance: { error: { description: 'No fixture' } } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected external request in accounts test: ${url.href}`);
  };
}

function browserKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookie(setCookies) {
  const raw = (setCookies || []).find((item) => item.startsWith('mp_session='));
  if (!raw) return '';
  const pair = raw.split(';')[0];
  return pair === 'mp_session=' ? '' : pair;
}

function tokenFromCookie(cookie) {
  return decodeURIComponent(cookie.slice('mp_session='.length));
}

function readStateFile() {
  return JSON.parse(fs.readFileSync(state.getStateFilePath(), 'utf8'));
}

test('Accounts, sessions, rate limits, and per-user isolation', async (t) => {
  installYahooFixture();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  function request(method, route, { body, cookie, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: route,
          method,
          headers: {
            ...(payload !== null
              ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
              : {}),
            ...(cookie ? { Cookie: cookie } : {}),
            ...headers,
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            text += chunk;
          });
          res.on('end', () => {
            let data = null;
            try {
              data = JSON.parse(text);
            } catch {
              data = null;
            }
            resolve({
              status: res.statusCode,
              headers: res.headers,
              setCookies: res.headers['set-cookie'] || [],
              data,
              text,
            });
          });
        }
      );
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  t.after(() => {
    globalThis.fetch = originalFetch;
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  let aliceCookie = '';
  let bobCookie = '';
  let aliceAlertId = '';

  await t.test('legacy single-user state is backed up and does not crash startup', () => {
    const backupFile = path.join(dataDir, 'state.v1.json');
    assert.equal(fs.existsSync(backupFile), true);
    const backup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
    assert.deepEqual(backup.watchlist, ['LEGACY']);
    assert.equal(backup.alerts[0].id, 'old-alert');

    const current = readStateFile();
    assert.equal(current.version, 2);
    assert.deepEqual(current.users, []);
    assert.deepEqual(current.sessions, []);
    assert.deepEqual(current.userStates, {});
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(state.getStateFilePath()).mode & 0o777, 0o600);
    }
  });

  await t.test('data routes return 401 without a session while health and session stay public', async () => {
    const routes = [
      ['GET', '/api/watchlist'],
      ['POST', '/api/watchlist', { symbol: 'AAPL' }],
      ['DELETE', '/api/watchlist/AAPL'],
      ['GET', '/api/watchlists'],
      ['POST', '/api/watchlists', { name: 'Test' }],
      ['PUT', '/api/watchlists/order', { ids: [] }],
      ['PATCH', '/api/watchlists/list-id', { name: 'Test' }],
      ['DELETE', '/api/watchlists/list-id'],
      ['POST', '/api/watchlists/list-id/symbols', { symbol: 'AAPL' }],
      ['DELETE', '/api/watchlists/list-id/symbols/AAPL'],
      ['GET', '/api/alerts'],
      ['POST', '/api/alerts', { symbol: 'AAPL', type: 'price_above', value: 1 }],
      ['POST', '/api/alerts/check'],
      ['POST', '/api/alerts/alert-id/reset'],
      ['DELETE', '/api/alerts/alert-id'],
      ['POST', '/api/notifications/read', {}],
      ['GET', '/api/analyses'],
      ['GET', '/api/push/config'],
      ['POST', '/api/push/subscribe', {}],
      ['DELETE', '/api/push/subscribe', { endpoint: 'https://web.push.apple.com/none' }],
      ['POST', '/api/push/test', {}],
      ['GET', '/api/discovery'],
      ['GET', '/api/search?q=apple'],
      ['GET', '/api/stocks/AAPL/overview'],
      ['GET', '/api/news'],
      ['GET', '/api/news?scope=watchlist'],
      ['GET', '/api/portfolio'],
      ['GET', '/api/portfolio/overview'],
      ['POST', '/api/portfolio', { symbol: 'AAPL', quantity: 1, buyPrice: 10, buyDate: '2026-01-01' }],
      ['POST', '/api/portfolio/import', { rows: [] }],
      ['POST', '/api/portfolio/import/screenshot', {}],
      ['PUT', '/api/portfolio/some-id', { quantity: 2 }],
      ['DELETE', '/api/portfolio/some-id'],
    ];
    for (const [method, route, body] of routes) {
      const res = await request(method, route, { body });
      assert.equal(res.status, 401, `${method} ${route} should require a session`);
      assert.equal(res.data?.error, 'Sign in to continue.');
    }

    const health = await request('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const session = await request('GET', '/api/auth/session');
    assert.equal(session.status, 200);
    assert.equal(session.data.user, null);
  });

  await t.test('sign up creates a lowercased account, slow password hash, and secure session cookie', async () => {
    const res = await request('POST', '/api/auth/register', {
      body: { email: 'Alice@Example.com', password: 'Alice-pass-123' },
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.user.email, 'alice@example.com');
    assert.deepEqual(Object.keys(res.data.user).sort(), ['createdAt', 'email', 'id']);
    assert.equal(JSON.stringify(res.data).includes('passwordHash'), false);

    const rawCookie = res.setCookies.find((item) => item.startsWith('mp_session='));
    assert.ok(rawCookie);
    assert.match(rawCookie, /;\s*HttpOnly/i);
    assert.match(rawCookie, /;\s*SameSite=Lax/i);
    assert.match(rawCookie, /;\s*Path=\//i);
    assert.doesNotMatch(rawCookie, /;\s*Secure/i);
    const maxAge = Number(rawCookie.match(/Max-Age=(\d+)/i)?.[1]);
    assert.ok(maxAge >= 30 * 24 * 60 * 60 - 5 && maxAge <= 30 * 24 * 60 * 60, `unexpected Max-Age ${maxAge}`);
    aliceCookie = parseCookie(res.setCookies);
    const token = tokenFromCookie(aliceCookie);
    assert.ok(token.length >= 43, 'session token should contain at least 32 random bytes');

    const stored = readStateFile();
    assert.equal(stored.users.length, 1);
    assert.equal(stored.users[0].email, 'alice@example.com');
    assert.match(stored.users[0].passwordHash, /^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    assert.equal(stored.users[0].passwordHash.includes('Alice-pass-123'), false);
    assert.equal(stored.sessions.length, 1);
    assert.equal(stored.sessions[0].tokenHash, hashToken(token));
    assert.equal(stored.sessions[0].tokenHash.includes(token), false);
    assert.equal(stored.sessions[0].expiresAt - stored.sessions[0].lastSeenAt, auth.SESSION_TTL_MS);
    assert.equal(fs.readFileSync(state.getStateFilePath(), 'utf8').includes(token), false);
    assert.equal(stored.userStates[stored.users[0].id].watchlists.length, 1);
    assert.equal(stored.userStates[stored.users[0].id].watchlists[0].name, 'My Watchlist');
    assert.deepEqual(stored.userStates[stored.users[0].id].watchlists[0].symbols, state.DEFAULT_SYMBOLS);
    assert.equal('watchlist' in stored.userStates[stored.users[0].id], false);

    const session = await request('GET', '/api/auth/session', { cookie: aliceCookie });
    assert.equal(session.status, 200);
    assert.equal(session.data.user.email, 'alice@example.com');

    const watchlist = await request('GET', '/api/watchlist', { cookie: aliceCookie });
    assert.equal(watchlist.status, 200);
    assert.deepEqual(watchlist.data.symbols, state.DEFAULT_SYMBOLS);
  });

  await t.test('rejects invalid input, duplicate email, and the wrong password', async () => {
    const shortPassword = await request('POST', '/api/auth/register', {
      body: { email: 'short@example.com', password: '1234567' },
    });
    assert.equal(shortPassword.status, 400);
    assert.match(shortPassword.data.error, /at least 8 characters/i);

    const badEmail = await request('POST', '/api/auth/register', {
      body: { email: 'not-an-email', password: 'long-enough-password' },
    });
    assert.equal(badEmail.status, 400);
    assert.match(badEmail.data.error, /valid email/i);

    const duplicate = await request('POST', '/api/auth/register', {
      body: { email: 'ALICE@example.com', password: 'Another-pass-456' },
    });
    assert.equal(duplicate.status, 409);
    assert.match(duplicate.data.error, /already exists/i);
    assert.equal(readStateFile().users.length, 1);

    const wrong = await request('POST', '/api/auth/login', {
      body: { email: 'alice@example.com', password: 'wrong-password' },
    });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.data.error, 'Email or password is not correct.');
    assert.equal(parseCookie(wrong.setCookies), '');

    const unknown = await request('POST', '/api/auth/login', {
      body: { email: 'nobody@example.com', password: 'wrong-password' },
    });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.data.error, 'Email or password is not correct.');

    const login = await request('POST', '/api/auth/login', {
      body: { email: 'ALICE@EXAMPLE.COM', password: 'Alice-pass-123' },
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.email, 'alice@example.com');
    const loginCookie = parseCookie(login.setCookies);
    assert.ok(loginCookie);

    const logout = await request('POST', '/api/auth/logout', { cookie: loginCookie });
    assert.equal(logout.status, 200);
    assert.equal(logout.data.ok, true);
    assert.match(logout.setCookies[0], /mp_session=;.*Max-Age=0/i);
    const afterLogout = await request('GET', '/api/watchlist', { cookie: loginCookie });
    assert.equal(afterLogout.status, 401);

    // The original sign-up session stays valid on another device.
    const stillValid = await request('GET', '/api/auth/session', { cookie: aliceCookie });
    assert.equal(stillValid.data.user.email, 'alice@example.com');
  });

  await t.test('rate limits sign in and sign up after 10 tries per IP and email in 15 minutes', async () => {
    for (let i = 0; i < 10; i += 1) {
      const attempt = await request('POST', '/api/auth/login', {
        body: { email: 'ratelimit@example.com', password: 'wrong-password' },
      });
      assert.equal(attempt.status, 401);
    }
    const blocked = await request('POST', '/api/auth/login', {
      body: { email: 'ratelimit@example.com', password: 'wrong-password' },
    });
    assert.equal(blocked.status, 429);
    assert.match(blocked.data.error, /too many attempts/i);
    assert.ok(Number(blocked.headers['retry-after']) > 0);
    assert.ok(Number(blocked.headers['retry-after']) <= 15 * 60);

    const blockedSignup = await request('POST', '/api/auth/register', {
      body: { email: 'RATELIMIT@example.com', password: 'Valid-pass-123' },
    });
    assert.equal(blockedSignup.status, 429);

    const otherEmail = await request('POST', '/api/auth/register', {
      body: { email: 'not-limited@example.com', password: 'Valid-pass-123' },
    });
    assert.equal(otherEmail.status, 201);

    // A second cap per IP address limits total attempts even when emails change.
    const ipRequest = { ip: '203.0.113.50', socket: {} };
    for (let i = 0; i < 100; i += 1) {
      assert.equal(auth.checkAuthRateLimit(ipRequest, `person${i}@example.com`).allowed, true);
    }
    const ipBlocked = auth.checkAuthRateLimit(ipRequest, 'new-person@example.com');
    assert.equal(ipBlocked.allowed, false);
    assert.ok(ipBlocked.retryAfterSeconds > 0);
  });

  await t.test('second account gets default data and a Secure cookie over HTTPS', async () => {
    const res = await request('POST', '/api/auth/register', {
      body: { email: 'Bob@Example.com', password: 'Bob-pass-1234' },
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.user.email, 'bob@example.com');
    const rawCookie = res.setCookies.find((item) => item.startsWith('mp_session='));
    assert.match(rawCookie, /;\s*Secure/i);
    assert.match(rawCookie, /;\s*HttpOnly/i);
    assert.match(rawCookie, /;\s*SameSite=Lax/i);
    bobCookie = parseCookie(res.setCookies);

    const bobWatchlist = await request('GET', '/api/watchlist', { cookie: bobCookie });
    assert.equal(bobWatchlist.status, 200);
    assert.deepEqual(bobWatchlist.data.symbols, state.DEFAULT_SYMBOLS);

    const stored = readStateFile();
    // Alice, the not-limited account from the rate-limit test, and Bob.
    assert.equal(stored.users.length, 3);
    assert.equal(stored.users.filter((user) => user.email === 'bob@example.com').length, 1);
  });

  await t.test('watchlists, analyses, alerts, and notifications are isolated per user', async () => {
    // Alice removes AAPL and adds AMD. Bob keeps the default list.
    const remove = await request('DELETE', '/api/watchlist/AAPL', { cookie: aliceCookie });
    assert.equal(remove.status, 200);
    assert.equal(remove.data.removed, true);
    const add = await request('POST', '/api/watchlist', {
      cookie: aliceCookie,
      body: { symbol: 'AMD' },
    });
    assert.equal(add.status, 200);
    assert.equal(add.data.added, true);

    const aliceWatchlist = await request('GET', '/api/watchlist', { cookie: aliceCookie });
    assert.equal(aliceWatchlist.data.symbols.includes('AMD'), true);
    assert.equal(aliceWatchlist.data.symbols.includes('AAPL'), false);
    const bobWatchlist = await request('GET', '/api/watchlist', { cookie: bobCookie });
    assert.equal(bobWatchlist.data.symbols.includes('AAPL'), true);
    assert.equal(bobWatchlist.data.symbols.includes('AMD'), false);

    const aliceAnalysis = await request('GET', '/api/analyses', { cookie: aliceCookie });
    assert.equal(aliceAnalysis.status, 200);
    assert.deepEqual(aliceAnalysis.data.symbols, aliceWatchlist.data.symbols);
    const bobAnalysis = await request('GET', '/api/analyses', { cookie: bobCookie });
    assert.equal(bobAnalysis.status, 200);
    assert.deepEqual(bobAnalysis.data.symbols, state.DEFAULT_SYMBOLS);

    const created = await request('POST', '/api/alerts', {
      cookie: aliceCookie,
      body: { symbol: 'AMD', type: 'price_above', value: 999999 },
    });
    assert.equal(created.status, 201);
    aliceAlertId = created.data.alert.id;

    const aliceAlerts = await request('GET', '/api/alerts', { cookie: aliceCookie });
    assert.equal(aliceAlerts.status, 200);
    assert.equal(aliceAlerts.data.alerts.length, 1);
    assert.equal(aliceAlerts.data.alerts[0].id, aliceAlertId);

    const bobAlerts = await request('GET', '/api/alerts', { cookie: bobCookie });
    assert.equal(bobAlerts.status, 200);
    assert.equal(bobAlerts.data.alerts.length, 0);
    assert.equal(bobAlerts.data.notifications.length, 0);
    assert.equal(bobAlerts.data.unreadCount, 0);
    assert.equal(bobAlerts.data.push.deviceCount, 0);

    const bobRead = await request('POST', '/api/notifications/read', { cookie: bobCookie, body: {} });
    assert.equal(bobRead.status, 200);
    assert.equal(bobRead.data.unreadCount, 0);

    const bobDeleteAliceAlert = await request('DELETE', `/api/alerts/${encodeURIComponent(aliceAlertId)}`, {
      cookie: bobCookie,
    });
    assert.equal(bobDeleteAliceAlert.status, 404);
    const bobResetAliceAlert = await request('POST', `/api/alerts/${encodeURIComponent(aliceAlertId)}/reset`, {
      cookie: bobCookie,
    });
    assert.equal(bobResetAliceAlert.status, 404);

    const aliceAfterBob = await request('GET', '/api/alerts', { cookie: aliceCookie });
    assert.equal(aliceAfterBob.data.alerts.length, 1);
    assert.equal(aliceAfterBob.data.alerts[0].active, true);

    // The manual alert check route only checks the signed-in user's alerts.
    for (let i = 0; i < 100 && alerts.getAlertCheckMeta().running; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const bobCheck = await request('POST', '/api/alerts/check', { cookie: bobCookie, body: {} });
    assert.equal(bobCheck.status, 200);
    assert.equal(bobCheck.data.checked, 0);
    assert.equal(bobCheck.data.triggered.length, 0);
    const aliceCheck = await request('POST', '/api/alerts/check', { cookie: aliceCookie, body: {} });
    assert.equal(aliceCheck.status, 200);
    assert.equal(aliceCheck.data.checked, 1);
    assert.equal(aliceCheck.data.triggered.length, 0);
    const aliceAfterCheck = await request('GET', '/api/alerts', { cookie: aliceCookie });
    assert.equal(aliceAfterCheck.data.alerts[0].active, true);

    // The watchlist flag on stock details uses the signed-in user's watchlist.
    const aliceOverview = await request('GET', '/api/stocks/AMD/overview', { cookie: aliceCookie });
    assert.equal(aliceOverview.status, 200);
    assert.equal(aliceOverview.data.inWatchlist, true);
    const bobOverview = await request('GET', '/api/stocks/AMD/overview', { cookie: bobCookie });
    assert.equal(bobOverview.status, 200);
    assert.equal(bobOverview.data.inWatchlist, false);
  });

  await t.test('push subscriptions and test push use only the signed-in user', async () => {
    const aliceEndpoint = 'https://web.push.apple.com/fixture-account-alice';
    const bobEndpoint = 'https://fcm.googleapis.com/wp/fixture-account-bob';

    const bobNoDeviceTest = await request('POST', '/api/push/test', { cookie: bobCookie, body: {} });
    assert.equal(bobNoDeviceTest.status, 400);
    assert.match(bobNoDeviceTest.data.error, /No devices are registered/i);

    const subscribeAlice = await request('POST', '/api/push/subscribe', {
      cookie: aliceCookie,
      body: { subscription: { endpoint: aliceEndpoint, expirationTime: null, keys: browserKeys() } },
    });
    assert.equal(subscribeAlice.status, 201);
    assert.equal(subscribeAlice.data.deviceCount, 1);

    const bobConfig = await request('GET', '/api/push/config', { cookie: bobCookie });
    assert.equal(bobConfig.status, 200);
    assert.equal(bobConfig.data.deviceCount, 0);

    const bobDeleteAlice = await request('DELETE', '/api/push/subscribe', {
      cookie: bobCookie,
      body: { endpoint: aliceEndpoint },
    });
    assert.equal(bobDeleteAlice.status, 200);
    assert.equal(bobDeleteAlice.data.removed, false);
    assert.equal(bobDeleteAlice.data.deviceCount, 0);

    // Bob cannot claim or remove Alice's endpoint.
    const bobClaimAlice = await request('POST', '/api/push/subscribe', {
      cookie: bobCookie,
      body: { subscription: { endpoint: aliceEndpoint, expirationTime: null, keys: browserKeys() } },
    });
    assert.equal(bobClaimAlice.status, 409);
    assert.match(bobClaimAlice.data.error, /another account/i);
    const aliceAfterClaim = await request('GET', '/api/push/config', { cookie: aliceCookie });
    assert.equal(aliceAfterClaim.data.deviceCount, 1);
    const bobAfterClaim = await request('GET', '/api/push/config', { cookie: bobCookie });
    assert.equal(bobAfterClaim.data.deviceCount, 0);

    const aliceConfig = await request('GET', '/api/push/config', { cookie: aliceCookie });
    assert.equal(aliceConfig.data.deviceCount, 1);

    const bobNoDeviceTestAgain = await request('POST', '/api/push/test', { cookie: bobCookie, body: {} });
    assert.equal(bobNoDeviceTestAgain.status, 400);

    const subscribeBob = await request('POST', '/api/push/subscribe', {
      cookie: bobCookie,
      body: { subscription: { endpoint: bobEndpoint, expirationTime: null, keys: browserKeys() } },
    });
    assert.equal(subscribeBob.status, 201);
    assert.equal(subscribeBob.data.deviceCount, 1);
    const aliceAfterBobSubscribe = await request('GET', '/api/push/config', { cookie: aliceCookie });
    assert.equal(aliceAfterBobSubscribe.data.deviceCount, 1);

    const stored = readStateFile();
    const aliceId = stored.users.find((user) => user.email === 'alice@example.com').id;
    const bobId = stored.users.find((user) => user.email === 'bob@example.com').id;
    assert.equal(Object.keys(stored.userStates).length, stored.users.length);
    assert.deepEqual(
      stored.userStates[aliceId].pushSubscriptions.map((item) => item.endpoint),
      [aliceEndpoint]
    );
    assert.deepEqual(
      stored.userStates[bobId].pushSubscriptions.map((item) => item.endpoint),
      [bobEndpoint]
    );
  });

  await t.test('session expiry slides forward and refreshes the cookie', async () => {
    const oldToken = tokenFromCookie(bobCookie);
    const oldHash = hashToken(oldToken);
    const now = Date.now();
    const stored = readStateFile();
    const session = stored.sessions.find((item) => item.tokenHash === oldHash);
    assert.ok(session, 'Bob session should be stored server side');
    session.lastSeenAt = now - 2 * 60 * 60 * 1000;
    session.expiresAt = now + 20 * 24 * 60 * 60 * 1000;
    fs.writeFileSync(state.getStateFilePath(), JSON.stringify(stored, null, 2), 'utf8');
    const bumped = new Date(now + 5000);
    fs.utimesSync(state.getStateFilePath(), bumped, bumped);

    const res = await request('GET', '/api/auth/session', { cookie: bobCookie });
    assert.equal(res.status, 200);
    assert.equal(res.data.user.email, 'bob@example.com');
    const refreshed = res.setCookies.find((item) => item.startsWith('mp_session='));
    assert.ok(refreshed, 'sliding session should refresh the cookie');
    assert.equal(parseCookie(res.setCookies), bobCookie);

    const updated = readStateFile().sessions.find((item) => item.tokenHash === oldHash);
    assert.ok(updated.expiresAt > Date.now() + 29 * 24 * 60 * 60 * 1000);
    assert.ok(updated.lastSeenAt > Date.now() - 60 * 1000);
    assert.equal(updated.tokenHash, oldHash);
  });

  await t.test('expired sessions are rejected, cleared, and pruned on the next write', async () => {
    const login = await request('POST', '/api/auth/login', {
      body: { email: 'alice@example.com', password: 'Alice-pass-123' },
    });
    assert.equal(login.status, 200);
    const expiryCookie = parseCookie(login.setCookies);
    const tokenHash = hashToken(tokenFromCookie(expiryCookie));
    const now = Date.now();
    const stored = readStateFile();
    const session = stored.sessions.find((item) => item.tokenHash === tokenHash);
    assert.ok(session);
    session.expiresAt = now - 1000;
    session.lastSeenAt = now - 2000;
    fs.writeFileSync(state.getStateFilePath(), JSON.stringify(stored, null, 2), 'utf8');
    const bumped = new Date(now + 6000);
    fs.utimesSync(state.getStateFilePath(), bumped, bumped);

    const expired = await request('GET', '/api/watchlist', { cookie: expiryCookie });
    assert.equal(expired.status, 401);
    assert.equal(expired.data.error, 'Sign in to continue.');
    assert.match(expired.setCookies[0], /mp_session=;.*Max-Age=0/i);
    const sessionRes = await request('GET', '/api/auth/session', { cookie: expiryCookie });
    assert.equal(sessionRes.status, 200);
    assert.equal(sessionRes.data.user, null);

    // Any later state write prunes the expired row from disk.
    await request('POST', '/api/notifications/read', { cookie: aliceCookie, body: {} });
    const after = readStateFile();
    assert.equal(after.sessions.some((item) => item.tokenHash === tokenHash), false);
  });

  await t.test('sign out revokes the server-side session and clears the cookie', async () => {
    const before = readStateFile().sessions.length;
    const logout = await request('POST', '/api/auth/logout', { cookie: aliceCookie });
    assert.equal(logout.status, 200);
    assert.equal(logout.data.ok, true);
    assert.match(logout.setCookies[0], /mp_session=;.*Max-Age=0/i);

    const stored = readStateFile();
    assert.equal(stored.sessions.length, before - 1);
    const tokenHash = hashToken(tokenFromCookie(aliceCookie));
    assert.equal(stored.sessions.some((session) => session.tokenHash === tokenHash), false);

    const after = await request('GET', '/api/alerts', { cookie: aliceCookie });
    assert.equal(after.status, 401);
    const session = await request('GET', '/api/auth/session', { cookie: aliceCookie });
    assert.equal(session.status, 200);
    assert.equal(session.data.user, null);
  });
});
