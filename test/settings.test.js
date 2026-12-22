import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'yahoo');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-settings-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const { app } = await import('../server/index.js');
const originalFetch = globalThis.fetch;
const chart1d = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'chart-aapl-1d.json'), 'utf8'));
const stateFile = path.join(dataDir, 'state.json');
let quoteFetches = 0;

function readStateFile() {
  return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
}

function stubQuoteFetch() {
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const host = url.hostname;
    if ((host === 'query1.finance.yahoo.com' || host === 'query2.finance.yahoo.com') && /^\/v8\/finance\/chart\/NBIS$/.test(url.pathname)) {
      quoteFetches += 1;
      const doc = structuredClone(chart1d);
      const meta = doc.chart.result[0].meta;
      meta.symbol = 'NBIS';
      meta.regularMarketPrice = 30;
      meta.chartPreviousClose = 28;
      meta.previousClose = 28;
      meta.longName = 'Nebius Group N.V.';
      meta.shortName = 'Nebius Group N.V.';
      meta.currency = 'USD';
      return new Response(JSON.stringify(doc), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected external request in settings test: ${url.href}`);
  };
}

test('Streamer mode is saved per account and redacts portfolio data', async (t) => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  function request(method, route, { body, cookie, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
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
            resolve({ status: res.statusCode, text, data });
          });
        }
      );
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  async function registerCookie(email) {
    const res = await new Promise((resolve, reject) => {
      const body = JSON.stringify({ email, password: 'Streamer-test-123' });
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/auth/register',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        },
        (r) => {
          let text = '';
          r.setEncoding('utf8');
          r.on('data', (chunk) => {
            text += chunk;
          });
          r.on('end', () => resolve({ status: r.statusCode, setCookies: r.headers['set-cookie'] || [], text }));
        }
      );
      req.on('error', reject);
      req.write(body);
      req.end();
    });
    assert.equal(res.status, 201, `register ${email}: ${res.text}`);
    const raw = res.setCookies.find((item) => item.startsWith('mp_session='));
    return raw.split(';')[0];
  }

  async function loginCookie(email) {
    const body = JSON.stringify({ email, password: 'Streamer-test-123' });
    const res = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/auth/login',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        },
        (r) => {
          let text = '';
          r.setEncoding('utf8');
          r.on('data', (chunk) => {
            text += chunk;
          });
          r.on('end', () => resolve({ status: r.statusCode, setCookies: r.headers['set-cookie'] || [], text }));
        }
      );
      req.on('error', reject);
      req.write(body);
      req.end();
    });
    assert.equal(res.status, 200, `login ${email}: ${res.text}`);
    const raw = res.setCookies.find((item) => item.startsWith('mp_session='));
    return raw.split(';')[0];
  }

  try {
    stubQuoteFetch();

    await t.test('settings endpoints need a session and store the switch on the account', async () => {
      const anonymousGet = await request('GET', '/api/settings');
      assert.equal(anonymousGet.status, 401);
      const anonymousPut = await request('PUT', '/api/settings', { body: { streamerMode: true } });
      assert.equal(anonymousPut.status, 401);

      const alice = await registerCookie('settings-alice@example.com');
      const initial = await request('GET', '/api/settings', { cookie: alice });
      assert.equal(initial.status, 200);
      assert.deepEqual(initial.data, { streamerMode: false });

      const invalid = await request('PUT', '/api/settings', { cookie: alice, body: { streamerMode: 'yes' } });
      assert.equal(invalid.status, 400);
      assert.match(invalid.data.error, /on or off/i);
      const empty = await request('PUT', '/api/settings', { cookie: alice, body: {} });
      assert.equal(empty.status, 400);

      const enabled = await request('PUT', '/api/settings', { cookie: alice, body: { streamerMode: true } });
      assert.equal(enabled.status, 200);
      assert.deepEqual(enabled.data, { streamerMode: true });

      // Saved in the account's server state file.
      const stateDoc = readStateFile();
      const aliceId = stateDoc.users.find((user) => user.email === 'settings-alice@example.com').id;
      assert.equal(stateDoc.userStates[aliceId].settings.streamerMode, true);

      // A second session (another device) reads the same setting.
      const secondDevice = await loginCookie('settings-alice@example.com');
      const fromSecondDevice = await request('GET', '/api/settings', { cookie: secondDevice });
      assert.equal(fromSecondDevice.status, 200);
      assert.equal(fromSecondDevice.data.streamerMode, true);

      // PATCH also works, and turning it off is saved.
      const disabled = await request('PATCH', '/api/settings', { cookie: alice, body: { streamerMode: false } });
      assert.equal(disabled.status, 200);
      assert.deepEqual(disabled.data, { streamerMode: false });
      const readBack = await request('GET', '/api/settings', { cookie: secondDevice });
      assert.equal(readBack.data.streamerMode, false);

      // Older state files without a settings field load as streamer mode off.
      const fileDoc = readStateFile();
      delete fileDoc.userStates[aliceId].settings;
      fs.writeFileSync(stateFile, JSON.stringify(fileDoc, null, 2));
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(stateFile, future, future);
      const afterOldState = await request('GET', '/api/settings', { cookie: alice });
      assert.equal(afterOldState.status, 200);
      assert.deepEqual(afterOldState.data, { streamerMode: false });

      // Another account keeps its own default.
      const bob = await registerCookie('settings-bob@example.com');
      const bobSettings = await request('GET', '/api/settings', { cookie: bob });
      assert.equal(bobSettings.data.streamerMode, false);
    });

    await t.test('portfolio list, overview and writes are hidden while streamer mode is on', async () => {
      const carol = await registerCookie('settings-carol@example.com');
      const lot1 = await request('POST', '/api/portfolio', {
        cookie: carol,
        body: { symbol: 'NBIS', quantity: 10, buyPrice: 20, buyDate: '2026-11-01' },
      });
      assert.equal(lot1.status, 201);
      const lot2 = await request('POST', '/api/portfolio', {
        cookie: carol,
        body: { symbol: 'NBIS', quantity: 5, buyPrice: 50, buyDate: '2026-12-01' },
      });
      assert.equal(lot2.status, 201);
      const holdingId = lot1.data.holding.id;

      const normalList = await request('GET', '/api/portfolio', { cookie: carol });
      assert.equal(normalList.status, 200);
      assert.equal(normalList.data.holdings.length, 2);
      const normalOverview = await request('GET', '/api/portfolio/overview', { cookie: carol });
      assert.equal(normalOverview.status, 200);
      assert.equal(normalOverview.data.holdings.length, 2);
      assert.equal(normalOverview.data.positions.length, 1);
      assert.equal(normalOverview.data.positions[0].symbol, 'NBIS');
      assert.equal(normalOverview.data.summary.holdingCount, 2);

      const enabled = await request('PUT', '/api/settings', { cookie: carol, body: { streamerMode: true } });
      assert.equal(enabled.status, 200);

      const fetchesBefore = quoteFetches;
      const hiddenList = await request('GET', '/api/portfolio', { cookie: carol });
      assert.equal(hiddenList.status, 200);
      assert.deepEqual(hiddenList.data.holdings, []);
      assert.equal(hiddenList.data.hidden, true);
      assert.equal(hiddenList.data.streamerMode, true);
      assert.equal(hiddenList.text.includes('NBIS'), false);

      const hiddenOverview = await request('GET', '/api/portfolio/overview', { cookie: carol });
      assert.equal(hiddenOverview.status, 200);
      assert.deepEqual(hiddenOverview.data.holdings, []);
      assert.deepEqual(hiddenOverview.data.positions, []);
      assert.deepEqual(hiddenOverview.data.missing, []);
      assert.equal(hiddenOverview.data.summary, null);
      assert.equal(hiddenOverview.data.hidden, true);
      assert.equal(hiddenOverview.data.streamerMode, true);
      assert.equal(hiddenOverview.text.includes('NBIS'), false);
      assert.equal(hiddenOverview.text.includes('Nebius'), false);
      assert.equal(quoteFetches, fetchesBefore, 'redacted overview must not fetch or return quote data');

      // Portfolio writes are refused so no holding data can come back in a mutation response.
      const addBlocked = await request('POST', '/api/portfolio', {
        cookie: carol,
        body: { symbol: 'NBIS', quantity: 1, buyPrice: 1, buyDate: '2026-11-01' },
      });
      assert.equal(addBlocked.status, 409);
      assert.match(addBlocked.data.error, /streamer mode/i);
      const editBlocked = await request('PUT', `/api/portfolio/${encodeURIComponent(holdingId)}`, {
        cookie: carol,
        body: { quantity: 99 },
      });
      assert.equal(editBlocked.status, 409);
      const deleteBlocked = await request('DELETE', `/api/portfolio/${encodeURIComponent(holdingId)}`, { cookie: carol });
      assert.equal(deleteBlocked.status, 409);
      const importBlocked = await request('POST', '/api/portfolio/import', {
        cookie: carol,
        body: { rows: [{ symbol: 'NBIS', quantity: 1, buyPrice: 1, buyDate: '2026-11-01' }] },
      });
      assert.equal(importBlocked.status, 409);
      const screenshotBlocked = await request('POST', '/api/portfolio/import/screenshot', {
        cookie: carol,
        headers: { 'Content-Type': 'image/png' },
        body: 'not-an-image',
      });
      assert.equal(screenshotBlocked.status, 409);

      // The saved holdings were not touched by the blocked writes.
      const carolId = readStateFile().users.find((user) => user.email === 'settings-carol@example.com').id;
      assert.equal(readStateFile().userStates[carolId].portfolio.length, 2);

      // Turning streamer mode off brings the same holdings and position back.
      const disabled = await request('PUT', '/api/settings', { cookie: carol, body: { streamerMode: false } });
      assert.equal(disabled.status, 200);
      const visibleList = await request('GET', '/api/portfolio', { cookie: carol });
      assert.equal(visibleList.data.holdings.length, 2);
      const visibleOverview = await request('GET', '/api/portfolio/overview', { cookie: carol });
      assert.equal(visibleOverview.status, 200);
      assert.equal(visibleOverview.data.holdings.length, 2);
      assert.equal(visibleOverview.data.positions.length, 1);
      assert.equal(visibleOverview.data.positions[0].quantity, 15);
      assert.equal(visibleOverview.data.positions[0].avgBuyPrice, 30);
      assert.equal(visibleOverview.data.summary.holdingCount, 2);
    });

    await t.test('a signed-out request never receives portfolio data', async () => {
      const list = await request('GET', '/api/portfolio');
      assert.equal(list.status, 401);
      assert.equal(list.text.includes('NBIS'), false);
      const overview = await request('GET', '/api/portfolio/overview');
      assert.equal(overview.status, 401);
      assert.equal(overview.text.includes('NBIS'), false);
    });
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
