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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-watchlists-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const legacyUserId = 'legacy-user-1';
const legacyAlert = {
  id: 'legacy-alert',
  symbol: 'MSFT',
  type: 'price_above',
  value: 1,
  active: true,
  createdAt: 1700000000000,
  triggeredAt: null,
  triggerCount: 0,
  lastSignal: null,
  lastScore: null,
  lastPrice: null,
  lastChangePercent: null,
};

// Old accounts state: one watchlist array per user, no named lists yet.
fs.writeFileSync(
  path.join(dataDir, 'state.json'),
  JSON.stringify(
    {
      version: 2,
      users: [
        {
          id: legacyUserId,
          email: 'legacy@example.com',
          passwordHash: 'scrypt$32768$8$1$legacy$hash',
          createdAt: 1700000000000,
        },
      ],
      sessions: [],
      userStates: {
        [legacyUserId]: {
          watchlist: ['AAPL', 'MSFT', 'AAPL'],
          alerts: [legacyAlert],
          notifications: [],
          pushSubscriptions: [],
        },
      },
    },
    null,
    2
  ),
  'utf8'
);

const state = await import('../server/state.js');
const auth = await import('../server/auth.js');
const { app } = await import('../server/index.js');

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
    throw new Error(`Unexpected external request in watchlists test: ${url.href}`);
  };
}

function parseCookie(setCookies) {
  const raw = (setCookies || []).find((item) => item.startsWith('mp_session='));
  if (!raw) return '';
  const pair = raw.split(';')[0];
  return pair === 'mp_session=' ? '' : pair;
}

function readStateFile() {
  return JSON.parse(fs.readFileSync(state.getStateFilePath(), 'utf8'));
}

test('Named watchlists: migration, CRUD, limits, alerts, and per-user isolation', async (t) => {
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

  async function register(email, password) {
    const res = await request('POST', '/api/auth/register', { body: { email, password } });
    assert.equal(res.status, 201, `register ${email}`);
    const cookie = parseCookie(res.setCookies);
    assert.ok(cookie);
    return { cookie, user: res.data.user };
  }

  t.after(() => {
    globalThis.fetch = originalFetch;
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  let alice = null;
  let bob = null;
  let techListId = '';
  let longTermId = '';
  let bobListId = '';

  await t.test('migrates the old single watchlist to "My Watchlist" and keeps alerts', async () => {
    const stored = readStateFile();
    const saved = stored.userStates[legacyUserId];
    assert.equal('watchlist' in saved, false);
    assert.equal(saved.watchlists.length, 1);
    assert.equal(saved.watchlists[0].name, 'My Watchlist');
    assert.deepEqual(saved.watchlists[0].symbols, ['AAPL', 'MSFT']);
    assert.equal(typeof saved.watchlists[0].id, 'string');
    assert.ok(saved.watchlists[0].id.length > 0);
    assert.deepEqual(saved.alerts, [legacyAlert]);

    const session = auth.startSession(legacyUserId);
    const cookie = `mp_session=${encodeURIComponent(session.token)}`;
    const lists = await request('GET', '/api/watchlists', { cookie });
    assert.equal(lists.status, 200);
    assert.equal(lists.data.watchlists.length, 1);
    assert.equal(lists.data.watchlists[0].name, 'My Watchlist');
    assert.deepEqual(lists.data.watchlists[0].symbols, ['AAPL', 'MSFT']);

    const legacy = await request('GET', '/api/watchlist', { cookie });
    assert.equal(legacy.status, 200);
    assert.deepEqual(legacy.data.symbols, ['AAPL', 'MSFT']);
    assert.equal(legacy.data.watchlist.id, lists.data.watchlists[0].id);
    assert.equal(legacy.data.watchlists.length, 1);

    const overview = await request('GET', '/api/stocks/MSFT/overview', { cookie });
    assert.equal(overview.status, 200);
    assert.equal(overview.data.inWatchlist, true);
  });

  await t.test('new watchlist routes require a session', async () => {
    const routes = [
      ['GET', '/api/watchlists'],
      ['POST', '/api/watchlists', { name: 'Test' }],
      ['PUT', '/api/watchlists/order', { ids: [] }],
      ['PATCH', '/api/watchlists/some-id', { name: 'Test' }],
      ['DELETE', '/api/watchlists/some-id'],
      ['POST', '/api/watchlists/some-id/symbols', { symbol: 'AAPL' }],
      ['DELETE', '/api/watchlists/some-id/symbols/AAPL'],
      ['GET', '/api/discovery'],
      ['GET', '/api/portfolio'],
      ['GET', '/api/portfolio/overview'],
      ['POST', '/api/portfolio', { symbol: 'AAPL', quantity: 1, buyPrice: 10, buyDate: '2026-01-01' }],
      ['PUT', '/api/portfolio/some-id', { quantity: 2 }],
      ['DELETE', '/api/portfolio/some-id'],
    ];
    for (const [method, route, body] of routes) {
      const res = await request(method, route, { body });
      assert.equal(res.status, 401, `${method} ${route} should require a session`);
      assert.equal(res.data.error, 'Sign in to continue.');
    }
  });

  await t.test('new users start with the default list and can create, rename, and validate lists', async () => {
    alice = await register('alice-lists@example.com', 'Alice-lists-123');
    assert.equal(state.DEFAULT_SYMBOLS.length, 7);

    const initial = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    assert.equal(initial.status, 200);
    assert.equal(initial.data.watchlists.length, 1);
    assert.equal(initial.data.watchlists[0].name, 'My Watchlist');
    assert.deepEqual(initial.data.watchlists[0].symbols, state.DEFAULT_SYMBOLS);
    assert.equal(initial.data.maxWatchlists, 10);

    const created = await request('POST', '/api/watchlists', {
      cookie: alice.cookie,
      body: { name: '  Tech Favorites  ' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.watchlist.name, 'Tech Favorites');
    assert.deepEqual(created.data.watchlist.symbols, []);
    assert.equal(created.data.watchlists.length, 2);
    techListId = created.data.watchlist.id;
    assert.ok(techListId);

    const empty = await request('POST', '/api/watchlists', { cookie: alice.cookie, body: { name: '   ' } });
    assert.equal(empty.status, 400);
    assert.match(empty.data.error, /enter a watchlist name/i);

    const missing = await request('POST', '/api/watchlists', { cookie: alice.cookie, body: {} });
    assert.equal(missing.status, 400);

    const tooLong = await request('POST', '/api/watchlists', {
      cookie: alice.cookie,
      body: { name: 'x'.repeat(41) },
    });
    assert.equal(tooLong.status, 400);
    assert.match(tooLong.data.error, /40 characters/i);

    const duplicate = await request('POST', '/api/watchlists', {
      cookie: alice.cookie,
      body: { name: 'tech favorites' },
    });
    assert.equal(duplicate.status, 409);
    assert.match(duplicate.data.error, /already have a watchlist/i);

    const duplicateDefault = await request('POST', '/api/watchlists', {
      cookie: alice.cookie,
      body: { name: 'my watchlist' },
    });
    assert.equal(duplicateDefault.status, 409);

    const renamed = await request('PATCH', `/api/watchlists/${encodeURIComponent(techListId)}`, {
      cookie: alice.cookie,
      body: { name: '  Long Term  ' },
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.watchlist.name, 'Long Term');
    longTermId = techListId;

    const renameDuplicate = await request('PATCH', `/api/watchlists/${encodeURIComponent(longTermId)}`, {
      cookie: alice.cookie,
      body: { name: 'MY WATCHLIST' },
    });
    assert.equal(renameDuplicate.status, 409);
    assert.match(renameDuplicate.data.error, /already have a watchlist/i);

    const renameEmpty = await request('PATCH', `/api/watchlists/${encodeURIComponent(longTermId)}`, {
      cookie: alice.cookie,
      body: { name: '  ' },
    });
    assert.equal(renameEmpty.status, 400);

    const renameUnknown = await request('PATCH', '/api/watchlists/not-a-list', {
      cookie: alice.cookie,
      body: { name: 'Anything' },
    });
    assert.equal(renameUnknown.status, 404);
  });

  await t.test('adds and removes tickers in a chosen list only, and alerts can use any list', async () => {
    const addAapl = await request('POST', `/api/watchlists/${encodeURIComponent(longTermId)}/symbols`, {
      cookie: alice.cookie,
      body: { symbol: 'aapl' },
    });
    assert.equal(addAapl.status, 200);
    assert.equal(addAapl.data.added, true);
    assert.deepEqual(addAapl.data.watchlist.symbols, ['AAPL']);
    assert.ok(addAapl.data.quote);
    assert.equal(addAapl.data.watchlist.id, longTermId);

    const addAmd = await request('POST', `/api/watchlists/${encodeURIComponent(longTermId)}/symbols`, {
      cookie: alice.cookie,
      body: { symbol: 'AMD' },
    });
    assert.equal(addAmd.status, 200);
    assert.equal(addAmd.data.added, true);
    assert.deepEqual(addAmd.data.watchlist.symbols, ['AAPL', 'AMD']);

    const duplicate = await request('POST', `/api/watchlists/${encodeURIComponent(longTermId)}/symbols`, {
      cookie: alice.cookie,
      body: { symbol: 'AMD' },
    });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.data.added, false);
    assert.equal(duplicate.data.alreadyExists, true);
    assert.deepEqual(duplicate.data.watchlist.symbols, ['AAPL', 'AMD']);

    const badSymbol = await request('POST', `/api/watchlists/${encodeURIComponent(longTermId)}/symbols`, {
      cookie: alice.cookie,
      body: { symbol: 'not a symbol!!' },
    });
    assert.equal(badSymbol.status, 400);

    // The first list is unchanged.
    const firstList = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    const myWatchlist = firstList.data.watchlists.find((list) => list.name === 'My Watchlist');
    assert.deepEqual(myWatchlist.symbols, state.DEFAULT_SYMBOLS);
    assert.equal(myWatchlist.symbols.includes('AMD'), false);

    // Legacy GET/DELETE can target a chosen list, and no watchlistId uses the first list.
    const chosen = await request(
      'GET',
      `/api/watchlist?watchlistId=${encodeURIComponent(longTermId)}`,
      { cookie: alice.cookie }
    );
    assert.equal(chosen.status, 200);
    assert.deepEqual(chosen.data.symbols, ['AAPL', 'AMD']);
    assert.equal(chosen.data.watchlist.id, longTermId);
    const defaultList = await request('GET', '/api/watchlist', { cookie: alice.cookie });
    assert.deepEqual(defaultList.data.symbols, state.DEFAULT_SYMBOLS);

    const removeAapl = await request(
      'DELETE',
      `/api/watchlists/${encodeURIComponent(longTermId)}/symbols/AAPL`,
      { cookie: alice.cookie }
    );
    assert.equal(removeAapl.status, 200);
    assert.equal(removeAapl.data.removed, true);
    assert.deepEqual(removeAapl.data.watchlist.symbols, ['AMD']);

    const removeAgain = await request(
      'DELETE',
      `/api/watchlists/${encodeURIComponent(longTermId)}/symbols/AAPL`,
      { cookie: alice.cookie }
    );
    assert.equal(removeAgain.status, 200);
    assert.equal(removeAgain.data.removed, false);

    const addUnknownList = await request('POST', '/api/watchlists/missing-list/symbols', {
      cookie: alice.cookie,
      body: { symbol: 'NVDA' },
    });
    assert.equal(addUnknownList.status, 404);

    // AMD is only in "Long Term", not in the first list, and alerts still allow it.
    const alert = await request('POST', '/api/alerts', {
      cookie: alice.cookie,
      body: { symbol: 'AMD', type: 'price_above', value: 999999 },
    });
    assert.equal(alert.status, 201);
    assert.equal(alert.data.alert.symbol, 'AMD');

    const overviewChosen = await request(
      'GET',
      `/api/stocks/AMD/overview?watchlistId=${encodeURIComponent(longTermId)}`,
      { cookie: alice.cookie }
    );
    assert.equal(overviewChosen.status, 200);
    assert.equal(overviewChosen.data.inWatchlist, true);
    const overviewDefault = await request('GET', '/api/stocks/AMD/overview', { cookie: alice.cookie });
    assert.equal(overviewDefault.status, 200);
    assert.equal(overviewDefault.data.inWatchlist, false);

    const stored = readStateFile().userStates[alice.user.id];
    assert.deepEqual(
      stored.watchlists.find((list) => list.id === longTermId).symbols,
      ['AMD']
    );
    assert.deepEqual(stored.watchlists.find((list) => list.name === 'My Watchlist').symbols, state.DEFAULT_SYMBOLS);

    // Keep the first list in sync through the old API path (targets the first list).
    const legacyRemove = await request('DELETE', '/api/watchlist/AAPL', { cookie: alice.cookie });
    assert.equal(legacyRemove.status, 200);
    assert.equal(legacyRemove.data.removed, true);
    assert.equal(legacyRemove.data.symbols.includes('AAPL'), false);
  });

  await t.test('deleting removes the list and its tickers, keeps alerts, and never removes the last list', async () => {
    const deleteFirst = await request('DELETE', '/api/watchlists/not-needed', { cookie: alice.cookie });
    assert.equal(deleteFirst.status, 404);

    const listsBefore = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    const myWatchlist = listsBefore.data.watchlists.find((list) => list.name === 'My Watchlist');
    const deleteMyWatchlist = await request('DELETE', `/api/watchlists/${encodeURIComponent(myWatchlist.id)}`, {
      cookie: alice.cookie,
    });
    assert.equal(deleteMyWatchlist.status, 200);
    assert.equal(deleteMyWatchlist.data.deleted, true);
    assert.equal(deleteMyWatchlist.data.watchlists.length, 1);
    assert.equal(deleteMyWatchlist.data.watchlists[0].id, longTermId);

    const second = await request('POST', '/api/watchlists', { cookie: alice.cookie, body: { name: 'Second' } });
    assert.equal(second.status, 201);

    const deleteLongTerm = await request('DELETE', `/api/watchlists/${encodeURIComponent(longTermId)}`, {
      cookie: alice.cookie,
    });
    assert.equal(deleteLongTerm.status, 200);
    assert.equal(deleteLongTerm.data.watchlists.length, 1);
    assert.equal(deleteLongTerm.data.watchlists[0].name, 'Second');
    assert.equal(deleteLongTerm.data.watchlists.some((list) => list.id === longTermId), false);

    // AMD was only in the deleted list. Its alert is still kept on the user account.
    const alerts = await request('GET', '/api/alerts', { cookie: alice.cookie });
    assert.equal(alerts.status, 200);
    assert.equal(alerts.data.alerts.some((item) => item.symbol === 'AMD'), true);

    const stored = readStateFile().userStates[alice.user.id];
    assert.equal(stored.watchlists.some((list) => list.id === longTermId), false);
    assert.equal(stored.watchlists.some((list) => list.symbols.includes('AMD')), false);

    const lastListId = second.data.watchlist.id;
    const deleteLast = await request('DELETE', `/api/watchlists/${encodeURIComponent(lastListId)}`, {
      cookie: alice.cookie,
    });
    assert.equal(deleteLast.status, 400);
    assert.match(deleteLast.data.error, /at least one watchlist/i);

    const after = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    assert.equal(after.data.watchlists.length, 1);
    assert.equal(after.data.watchlists[0].id, lastListId);

    // Create up to the 10-list cap, then reject the 11th.
    for (let i = 2; i <= 10; i += 1) {
      const extra = await request('POST', '/api/watchlists', {
        cookie: alice.cookie,
        body: { name: `List ${i}` },
      });
      assert.equal(extra.status, 201, `list ${i}`);
    }
    const overLimit = await request('POST', '/api/watchlists', {
      cookie: alice.cookie,
      body: { name: 'List 11' },
    });
    assert.equal(overLimit.status, 400);
    assert.match(overLimit.data.error, /up to 10 watchlists/i);
    const capped = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    assert.equal(capped.data.watchlists.length, 10);
  });

  await t.test('two users cannot see or change each other\'s watchlists', async () => {
    bob = await register('bob-lists@example.com', 'Bob-lists-1234');
    const bobLists = await request('GET', '/api/watchlists', { cookie: bob.cookie });
    assert.equal(bobLists.status, 200);
    assert.equal(bobLists.data.watchlists.length, 1);
    assert.equal(bobLists.data.watchlists[0].name, 'My Watchlist');
    assert.deepEqual(bobLists.data.watchlists[0].symbols, state.DEFAULT_SYMBOLS);
    assert.equal(bobLists.data.watchlists.some((list) => list.name.startsWith('List ')), false);

    const aliceLists = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    const aliceList = aliceLists.data.watchlists.find((list) => list.name === 'List 2');
    assert.ok(aliceList);

    // Bob's requests that name Alice's list id must not find or change it.
    const patch = await request('PATCH', `/api/watchlists/${encodeURIComponent(aliceList.id)}`, {
      cookie: bob.cookie,
      body: { name: 'Hijacked' },
    });
    assert.equal(patch.status, 404);
    const del = await request('DELETE', `/api/watchlists/${encodeURIComponent(aliceList.id)}`, {
      cookie: bob.cookie,
    });
    assert.equal(del.status, 404);
    const addSymbol = await request('POST', `/api/watchlists/${encodeURIComponent(aliceList.id)}/symbols`, {
      cookie: bob.cookie,
      body: { symbol: 'AAPL' },
    });
    assert.equal(addSymbol.status, 404);
    const removeSymbol = await request(
      'DELETE',
      `/api/watchlists/${encodeURIComponent(aliceList.id)}/symbols/AAPL`,
      { cookie: bob.cookie }
    );
    assert.equal(removeSymbol.status, 404);

    const aliceAfter = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    const aliceListAfter = aliceAfter.data.watchlists.find((list) => list.id === aliceList.id);
    assert.equal(aliceListAfter.name, 'List 2');
    assert.deepEqual(aliceListAfter.symbols, []);

    // Bob makes his own second list, empty. Adding and checking use only his chosen list.
    const bobSecond = await request('POST', '/api/watchlists', { cookie: bob.cookie, body: { name: 'Bob Tech' } });
    assert.equal(bobSecond.status, 201);
    bobListId = bobSecond.data.watchlist.id;
    const bobAdd = await request('POST', `/api/watchlists/${encodeURIComponent(bobListId)}/symbols`, {
      cookie: bob.cookie,
      body: { symbol: 'AMD' },
    });
    assert.equal(bobAdd.status, 200);
    assert.deepEqual(bobAdd.data.watchlist.symbols, ['AMD']);

    const bobDefault = await request('GET', '/api/watchlist', { cookie: bob.cookie });
    assert.equal(bobDefault.data.symbols.includes('AMD'), false);
    assert.deepEqual(bobDefault.data.symbols, state.DEFAULT_SYMBOLS);
    const bobChosen = await request('GET', `/api/watchlist?watchlistId=${encodeURIComponent(bobListId)}`, {
      cookie: bob.cookie,
    });
    assert.deepEqual(bobChosen.data.symbols, ['AMD']);

    // Alice's data is unchanged: Bob's AMD and list names did not leak into it.
    const aliceFinal = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    assert.equal(aliceFinal.data.watchlists.length, 10);
    assert.equal(aliceFinal.data.watchlists.some((list) => list.name === 'Bob Tech'), false);
    assert.equal(aliceFinal.data.watchlists.some((list) => list.symbols.includes('AMD')), false);

    const bobFinal = await request('GET', '/api/watchlists', { cookie: bob.cookie });
    assert.equal(bobFinal.data.watchlists.length, 2);
    assert.deepEqual(
      bobFinal.data.watchlists.find((list) => list.id === bobListId).symbols,
      ['AMD']
    );
  });
});
