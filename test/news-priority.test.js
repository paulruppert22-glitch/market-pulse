import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-news-priority-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const state = await import('../server/state.js');
const { app } = await import('../server/index.js');
const {
  allocateNewsSlots,
  applyNewsPriority,
  planWatchlistNews,
  NEWS_FEED_LIMIT,
  NEWS_SYMBOL_BUDGET,
  NEWS_TOTAL_SYMBOL_CAP,
} = await import('../server/newsPriority.js');

const originalFetch = globalThis.fetch;
const NEWS_BASE = Date.UTC(2026, 11, 20, 12, 0, 0);
const STORIES_PER_SYMBOL = 6;

// Higher value = older stories for that symbol.
const SYMBOL_AGE_MINUTES = {};
const CUSTOM_TITLES = {};
let fetchedNewsSymbols = [];

function setAges(groups) {
  for (const [minutes, symbols] of groups) {
    for (const symbol of symbols) SYMBOL_AGE_MINUTES[symbol] = minutes;
  }
}

function xmlEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function storyTitle(symbol, index) {
  return CUSTOM_TITLES[`${symbol}:${index}`] || `${symbol} company update ${index + 1}`;
}

function storyTime(symbol, index) {
  const age = SYMBOL_AGE_MINUTES[symbol] ?? 0;
  return NEWS_BASE - age * 60000 - index * 3600000;
}

function storyLink(symbol, index) {
  return `https://example.com/news/${symbol}/${index}`;
}

function rssFor(symbol) {
  const items = [];
  for (let i = 0; i < STORIES_PER_SYMBOL; i += 1) {
    const title = storyTitle(symbol, i);
    const publishedAt = new Date(storyTime(symbol, i)).toUTCString();
    items.push(
      `<item><title>${xmlEscape(title)}</title><link>${storyLink(symbol, i)}</link>` +
        `<description>${xmlEscape(title)} details</description><pubDate>${publishedAt}</pubDate></item>`
    );
  }
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Yahoo Finance</title>${items.join('')}</channel></rss>`;
}

function useNewsFixture() {
  fetchedNewsSymbols = [];
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname === 'feeds.finance.yahoo.com' && url.pathname === '/rss/2.0/headline') {
      const symbol = (url.searchParams.get('s') || '').toUpperCase();
      fetchedNewsSymbols.push(symbol);
      return new Response(rssFor(symbol), {
        status: 200,
        headers: { 'content-type': 'application/rss+xml' },
      });
    }
    throw new Error(`Unexpected external request in news priority test: ${url.href}`);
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

test('Watchlist priority and priority-based news feed', async (t) => {
  useNewsFixture();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  function request(method, route, { body, cookie } = {}) {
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
            resolve({ status: res.statusCode, headers: res.headers, setCookies: res.headers['set-cookie'] || [], data, text });
          });
        }
      );
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  async function register(email) {
    const res = await request('POST', '/api/auth/register', { body: { email, password: 'Priority-pass-123' } });
    assert.equal(res.status, 201, `register ${email}`);
    const cookie = parseCookie(res.setCookies);
    assert.ok(cookie);
    return { cookie, user: res.data.user };
  }

  function setWatchlists(userId, lists) {
    state.mutateState(userId, (draft) => {
      draft.watchlists = lists.map((list) => ({ id: list.id, name: list.name, symbols: [...list.symbols] }));
    });
  }

  async function listIds(cookie) {
    const res = await request('GET', '/api/watchlists', { cookie });
    assert.equal(res.status, 200);
    return res.data.watchlists.map((list) => list.id);
  }

  async function getWatchlistNews(cookie) {
    const res = await request('GET', '/api/news?scope=watchlist', { cookie });
    assert.equal(res.status, 200);
    return res.data;
  }

  t.after(() => {
    globalThis.fetch = originalFetch;
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await t.test('slot rule: 1/rank weights, 12 slots max, 30-symbol cap, and single list unchanged', () => {
    assert.equal(NEWS_SYMBOL_BUDGET, 12);
    assert.equal(NEWS_TOTAL_SYMBOL_CAP, 30);
    assert.equal(NEWS_FEED_LIMIT, 40);

    assert.deepEqual(allocateNewsSlots(0), []);
    assert.deepEqual(allocateNewsSlots(1), [12]);
    assert.deepEqual(allocateNewsSlots(2), [8, 4]);
    assert.deepEqual(allocateNewsSlots(3), [7, 3, 2]);
    assert.deepEqual(allocateNewsSlots(4), [6, 3, 2, 1]);

    for (let k = 5; k <= 10; k += 1) {
      const slots = allocateNewsSlots(k);
      assert.equal(slots.length, k);
      assert.equal(slots.reduce((sum, value) => sum + value, 0), 12, `k=${k} uses 12 slots`);
      for (let i = 1; i < slots.length; i += 1) {
        assert.ok(slots[i - 1] >= slots[i], `k=${k}: lower priority lists never get more slots`);
      }
      assert.ok(slots[0] > slots[slots.length - 1], `k=${k}: top list gets more than the lowest list`);
    }
    assert.deepEqual(allocateNewsSlots(10).slice(8), [0, 0]);
    assert.equal(
      allocateNewsSlots(4, 50).reduce((sum, value) => sum + value, 0),
      30,
      'budget never goes over 30 symbols total'
    );

    // 10 lists with 30 symbols each: still only 12 symbols, and the last two lists get 0 slots.
    const tenLists = Array.from({ length: 10 }, (_, listIndex) => ({
      id: `list-${listIndex + 1}`,
      name: `List ${listIndex + 1}`,
      symbols: Array.from({ length: 30 }, (_, symbolIndex) => `X${listIndex + 1}S${symbolIndex}`),
    }));
    const tenPlan = planWatchlistNews(tenLists);
    assert.equal(tenPlan.symbols.length, 12);
    assert.ok(tenPlan.symbols.length <= NEWS_TOTAL_SYMBOL_CAP);
    assert.equal(tenPlan.lists[0].slots, 4);
    assert.equal(tenPlan.lists[8].slots, 0);
    assert.equal(tenPlan.lists[9].slots, 0);
    assert.equal(tenPlan.lists[8].symbolCount, 30);

    // A symbol in two lists belongs to the higher-priority list only.
    const dupPlan = planWatchlistNews([
      { id: 'a', name: 'A', symbols: ['DUP', 'X1'] },
      { id: 'b', name: 'B', symbols: ['DUP', 'X2'] },
    ]);
    assert.deepEqual(dupPlan.symbols, ['DUP', 'X1', 'X2']);
    assert.equal(dupPlan.owners.DUP.watchlistId, 'a');
    assert.equal(dupPlan.owners.X2.watchlistId, 'b');
    assert.deepEqual(dupPlan.lists[0].symbols, ['DUP', 'X1']);
    assert.deepEqual(dupPlan.lists[1].symbols, ['X2']);
    assert.equal(dupPlan.lists[1].slots, 1);

    // applyNewsPriority keeps one-list items in date order and keeps their ticker as fetched.
    const soloPlan = planWatchlistNews([{ id: 'only', name: 'Only', symbols: ['AAA', 'BBB'] }]);
    const soloItems = [
      { id: 'old', title: 'AAA old', summary: '', ticker: 'AAA', publishedAt: 10, link: 'https://example.com/old' },
      { id: 'new', title: 'BBB new', summary: 'AAA mentioned', ticker: 'BBB', publishedAt: 20, link: 'https://example.com/new' },
    ];
    const soloOrdered = applyNewsPriority(soloItems, soloPlan, { multiList: false });
    assert.deepEqual(soloOrdered.map((item) => item.id), ['new', 'old']);
    assert.equal(soloOrdered[0].ticker, 'BBB');
    assert.equal(soloOrdered[0].listRank, 1);
    assert.equal(soloOrdered[0].watchlistName, 'Only');
  });

  await t.test('reorder route needs a session', async () => {
    const res = await request('PUT', '/api/watchlists/order', { body: { ids: [] } });
    assert.equal(res.status, 401);
    assert.equal(res.data.error, 'Sign in to continue.');
  });

  let alice = null;
  let bob = null;
  let aliceIdsFinal = [];

  await t.test('reorder persists, validates input, and changes the first list used by legacy routes', async () => {
    alice = await register('alice-priority@example.com');
    const initial = await request('GET', '/api/watchlists', { cookie: alice.cookie });
    assert.equal(initial.data.watchlists.length, 1);
    const myId = initial.data.watchlists[0].id;
    assert.equal(initial.data.watchlists[0].name, 'My Watchlist');

    const createdLong = await request('POST', '/api/watchlists', { cookie: alice.cookie, body: { name: 'Long Term' } });
    assert.equal(createdLong.status, 201);
    const longId = createdLong.data.watchlist.id;
    const createdLow = await request('POST', '/api/watchlists', { cookie: alice.cookie, body: { name: 'Low News' } });
    assert.equal(createdLow.status, 201);
    const lowId = createdLow.data.watchlist.id;

    // New lists start at the bottom of the priority order.
    assert.deepEqual(await listIds(alice.cookie), [myId, longId, lowId]);

    const reordered = await request('PUT', '/api/watchlists/order', {
      cookie: alice.cookie,
      body: { ids: [lowId, longId, myId] },
    });
    assert.equal(reordered.status, 200);
    assert.deepEqual(reordered.data.watchlists.map((list) => list.id), [lowId, longId, myId]);
    assert.deepEqual(await listIds(alice.cookie), [lowId, longId, myId]);
    assert.deepEqual(
      readStateFile().userStates[alice.user.id].watchlists.map((list) => list.id),
      [lowId, longId, myId],
      'priority order is saved in state.json'
    );

    // The first list in priority order is now the default list for old routes.
    const legacyDefault = await request('GET', '/api/watchlist', { cookie: alice.cookie });
    assert.equal(legacyDefault.status, 200);
    assert.equal(legacyDefault.data.watchlist.id, lowId);
    const legacyMy = await request('GET', `/api/watchlist?watchlistId=${encodeURIComponent(myId)}`, {
      cookie: alice.cookie,
    });
    assert.equal(legacyMy.data.watchlist.id, myId);

    const createdNew = await request('POST', '/api/watchlists', { cookie: alice.cookie, body: { name: 'Newest' } });
    const newId = createdNew.data.watchlist.id;
    assert.deepEqual(await listIds(alice.cookie), [lowId, longId, myId, newId]);

    const putBack = await request('PUT', '/api/watchlists/order', {
      cookie: alice.cookie,
      body: { ids: [myId, longId, lowId, newId] },
    });
    assert.equal(putBack.status, 200);
    const expected = [myId, longId, lowId, newId];

    const invalidBodies = [
      {},
      { ids: 'not-an-array' },
      { ids: [] },
      { ids: [myId] },
      { ids: [myId, longId, lowId, newId, 'extra'] },
      { ids: [myId, myId, longId, newId] },
      { ids: [myId, longId, lowId, 'ghost'] },
      { ids: [myId, longId, lowId, 5] },
      { ids: [myId, longId, lowId, '   '] },
    ];
    for (const body of invalidBodies) {
      const bad = await request('PUT', '/api/watchlists/order', { cookie: alice.cookie, body });
      assert.equal(bad.status, 400, `expected 400 for ${JSON.stringify(body && body.ids)}`);
      assert.match(bad.data.error, /watchlist ids/i);
      assert.deepEqual(await listIds(alice.cookie), expected, 'bad input must not change the order');
    }

    const legacyAfter = await request('GET', '/api/watchlist', { cookie: alice.cookie });
    assert.equal(legacyAfter.data.watchlist.id, myId);

    const finalOrder = await request('PUT', '/api/watchlists/order', {
      cookie: alice.cookie,
      body: { ids: [lowId, myId, newId, longId] },
    });
    assert.equal(finalOrder.status, 200);
    assert.deepEqual(
      readStateFile().userStates[alice.user.id].watchlists.map((list) => list.id),
      [lowId, myId, newId, longId]
    );
    aliceIdsFinal = [lowId, myId, newId, longId];
  });

  await t.test('two users cannot reorder each other\'s lists', async () => {
    bob = await register('bob-priority@example.com');
    const bobStart = await request('GET', '/api/watchlists', { cookie: bob.cookie });
    const bobFirst = bobStart.data.watchlists[0].id;
    assert.equal(bobStart.data.watchlists.length, 1);

    const hijack = await request('PUT', '/api/watchlists/order', {
      cookie: bob.cookie,
      body: { ids: aliceIdsFinal },
    });
    assert.equal(hijack.status, 400);
    assert.deepEqual(await listIds(bob.cookie), [bobFirst]);
    assert.deepEqual(await listIds(alice.cookie), aliceIdsFinal);

    const bobSecondRes = await request('POST', '/api/watchlists', { cookie: bob.cookie, body: { name: 'Bob Tech' } });
    const bobSecond = bobSecondRes.data.watchlist.id;

    const mixed = await request('PUT', '/api/watchlists/order', {
      cookie: bob.cookie,
      body: { ids: [bobSecond, aliceIdsFinal[0]] },
    });
    assert.equal(mixed.status, 400);
    const swapped = await request('PUT', '/api/watchlists/order', {
      cookie: bob.cookie,
      body: { ids: [aliceIdsFinal[0], aliceIdsFinal[1]] },
    });
    assert.equal(swapped.status, 400);
    assert.deepEqual(await listIds(bob.cookie), [bobFirst, bobSecond]);

    // Bob can reorder his own lists, and Alice's order stays the same.
    const bobOrder = await request('PUT', '/api/watchlists/order', {
      cookie: bob.cookie,
      body: { ids: [bobSecond, bobFirst] },
    });
    assert.equal(bobOrder.status, 200);
    assert.deepEqual(await listIds(bob.cookie), [bobSecond, bobFirst]);
    assert.deepEqual(await listIds(alice.cookie), aliceIdsFinal);
    assert.deepEqual(
      readStateFile().userStates[bob.user.id].watchlists.map((list) => list.id),
      [bobSecond, bobFirst]
    );
    assert.deepEqual(
      readStateFile().userStates[alice.user.id].watchlists.map((list) => list.id),
      aliceIdsFinal
    );
  });

  await t.test('news symbols and stories follow priority, with mentions using the highest-priority symbol', async () => {
    const carol = await register('carol-priority@example.com');
    const topSymbols = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'];
    const midSymbols = ['M1', 'M2', 'M3', 'M4'];
    const lowSymbols = ['L1', 'L2', 'L3'];
    setAges([
      [300, topSymbols],
      [150, midSymbols],
      [0, lowSymbols],
    ]);
    // This story comes from L1 (lowest list) but names C1 (top list), so it belongs to the top list.
    CUSTOM_TITLES['L1:0'] = 'C1 and L1 share a new product';
    setWatchlists(carol.user.id, [
      { id: 'core', name: 'Core', symbols: topSymbols },
      { id: 'watch', name: 'Watch', symbols: midSymbols },
      { id: 'fun', name: 'Fun', symbols: lowSymbols },
    ]);

    fetchedNewsSymbols = [];
    const data = await getWatchlistNews(carol.cookie);

    assert.deepEqual(data.symbols, ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'M1', 'M2', 'M3', 'L1', 'L2']);
    assert.deepEqual(data.lists, [
      { id: 'core', name: 'Core', rank: 1, symbolCount: 8, slots: 7, symbols: ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'] },
      { id: 'watch', name: 'Watch', rank: 2, symbolCount: 4, slots: 3, symbols: ['M1', 'M2', 'M3'] },
      { id: 'fun', name: 'Fun', rank: 3, symbolCount: 3, slots: 2, symbols: ['L1', 'L2'] },
    ]);
    assert.deepEqual([...fetchedNewsSymbols].sort(), [...data.symbols].sort());
    assert.equal(fetchedNewsSymbols.includes('C8'), false, '8th symbol of the top list is over its 7 slots');
    assert.equal(fetchedNewsSymbols.includes('M4'), false);
    assert.equal(fetchedNewsSymbols.includes('L3'), false);

    const items = data.items;
    assert.equal(items.length, 39, '23 top + 10 middle + 6 low');
    const counts = { 1: 0, 2: 0, 3: 0 };
    for (const item of items) {
      assert.ok(item.listRank >= 1 && item.listRank <= 3);
      counts[item.listRank] += 1;
      const list = data.lists[item.listRank - 1];
      assert.equal(item.watchlistId, list.id);
      assert.equal(item.watchlistName, list.name);
      assert.ok(list.symbols.includes(item.ticker), `${item.title} ticker ${item.ticker} belongs to rank ${item.listRank}`);
    }
    assert.deepEqual(counts, { 1: 23, 2: 10, 3: 6 });

    // Ranks never go down the feed, and each rank is sorted newest first.
    for (let i = 1; i < items.length; i += 1) {
      assert.ok(items[i - 1].listRank <= items[i].listRank, 'higher-priority news always comes first');
      if (items[i - 1].listRank === items[i].listRank) {
        assert.ok(items[i - 1].publishedAt >= items[i].publishedAt, 'same-list stories stay newest first');
      }
    }
    const rank1 = items.filter((item) => item.listRank === 1);
    const rank2 = items.filter((item) => item.listRank === 2);
    const rank3 = items.filter((item) => item.listRank === 3);
    assert.ok(items.indexOf(rank1[rank1.length - 1]) < items.indexOf(rank2[0]));
    assert.ok(items.indexOf(rank2[rank2.length - 1]) < items.indexOf(rank3[0]));
    assert.ok(rank3[0].publishedAt > rank1[rank1.length - 1].publishedAt, 'newer low-list stories still come after older top-list stories');

    // The multi-symbol story is filed under the top list and its top symbol.
    const shared = items.find((item) => item.title === 'C1 and L1 share a new product');
    assert.ok(shared, 'the shared story is kept');
    assert.equal(shared.ticker, 'C1');
    assert.equal(shared.watchlistId, 'core');
    assert.equal(shared.watchlistName, 'Core');
    assert.equal(shared.listRank, 1);
    assert.equal(items[0].title, 'C1 and L1 share a new product');

    // After Carol moves Fun to the top, the same request uses the new priority order.
    const reordered = await request('PUT', '/api/watchlists/order', {
      cookie: carol.cookie,
      body: { ids: ['fun', 'watch', 'core'] },
    });
    assert.equal(reordered.status, 200);
    const after = await getWatchlistNews(carol.cookie);
    // Base slots are [7, 3, 2]. Fun has only 3 symbols, so Watch and Core get more in the second pass.
    assert.deepEqual(after.symbols, ['L1', 'L2', 'L3', 'M1', 'M2', 'M3', 'M4', 'C1', 'C2', 'C3', 'C4', 'C5']);
    assert.deepEqual(after.lists.map((list) => [list.name, list.slots]), [['Fun', 3], ['Watch', 4], ['Core', 5]]);
    assert.ok(after.items.every((item) => item.listRank >= 1 && item.listRank <= 3));
    for (let i = 1; i < after.items.length; i += 1) {
      assert.ok(after.items[i - 1].listRank <= after.items[i].listRank);
    }
    // "C1 and L1 share a new product" now belongs to Fun (rank 1) and matches L1, which is in Fun.
    const sharedAfter = after.items.find((item) => item.title === 'C1 and L1 share a new product');
    assert.ok(sharedAfter);
    assert.equal(sharedAfter.listRank, 1);
    assert.equal(sharedAfter.watchlistName, 'Fun');
    assert.equal(sharedAfter.ticker, 'L1');
  });

  await t.test('empty lists are skipped and their slots move to the next lists', async () => {
    const dave = await register('dave-priority@example.com');
    setAges([
      [200, ['D1', 'D2', 'D3', 'D4', 'D5']],
      [100, ['F1', 'F2']],
    ]);
    setWatchlists(dave.user.id, [
      { id: 'empty-top', name: 'Empty Top', symbols: [] },
      { id: 'second', name: 'Second', symbols: ['D1', 'D2', 'D3', 'D4', 'D5'] },
      { id: 'empty-mid', name: 'Empty Mid', symbols: [] },
      { id: 'fourth', name: 'Fourth', symbols: ['F1', 'F2'] },
    ]);

    fetchedNewsSymbols = [];
    const data = await getWatchlistNews(dave.cookie);
    assert.deepEqual(data.symbols, ['D1', 'D2', 'D3', 'D4', 'D5', 'F1', 'F2']);
    assert.deepEqual(
      data.lists.map((list) => ({ id: list.id, rank: list.rank, slots: list.slots, symbolCount: list.symbolCount })),
      [
        { id: 'empty-top', rank: 1, slots: 0, symbolCount: 0 },
        { id: 'second', rank: 2, slots: 5, symbolCount: 5 },
        { id: 'empty-mid', rank: 3, slots: 0, symbolCount: 0 },
        { id: 'fourth', rank: 4, slots: 2, symbolCount: 2 },
      ]
    );
    assert.deepEqual([...fetchedNewsSymbols].sort(), ['D1', 'D2', 'D3', 'D4', 'D5', 'F1', 'F2']);
    assert.equal(data.items.length, 39, '28 from Second + 11 from Fourth');
    const ranks = [...new Set(data.items.map((item) => item.listRank))];
    assert.deepEqual(ranks, [2, 4]);
    const lastSecond = data.items.map((item) => item.listRank).lastIndexOf(2);
    const firstFourth = data.items.map((item) => item.listRank).indexOf(4);
    assert.ok(lastSecond < firstFourth);
  });

  await t.test('low lists get 0 slots with many lists, and all-empty lists return an empty feed', async () => {
    const eve = await register('eve-priority@example.com');
    const eveLists = Array.from({ length: 10 }, (_, index) => ({
      id: `e${index + 1}`,
      name: `List ${index + 1}`,
      symbols: [`E${index + 1}A`, `E${index + 1}B`],
    }));
    setWatchlists(eve.user.id, eveLists);

    fetchedNewsSymbols = [];
    const data = await getWatchlistNews(eve.cookie);
    assert.deepEqual(
      data.lists.map((list) => list.name),
      ['List 1', 'List 2', 'List 3', 'List 4', 'List 5', 'List 6', 'List 7', 'List 8', 'List 9', 'List 10']
    );
    assert.deepEqual(
      data.lists.filter((list) => list.symbolCount > 0 && list.slots === 0).map((list) => list.name),
      ['List 9', 'List 10']
    );
    // Base slots are [4, 2, 1, 1, 1, 1, 1, 1, 0, 0]. Short lists 1-4 leave 2 free slots,
    // and those go to the next lists in priority order (List 3, then List 4).
    assert.deepEqual(data.symbols, ['E1A', 'E1B', 'E2A', 'E2B', 'E3A', 'E3B', 'E4A', 'E4B', 'E5A', 'E6A', 'E7A', 'E8A']);
    assert.deepEqual(data.lists.map((list) => list.slots), [2, 2, 2, 2, 1, 1, 1, 1, 0, 0]);
    assert.equal(data.symbols.length, 12);
    assert.equal(fetchedNewsSymbols.includes('E9A'), false);
    assert.equal(fetchedNewsSymbols.includes('E10A'), false);
    assert.ok(data.items.length > 0 && data.items.length <= NEWS_FEED_LIMIT);
    assert.ok(data.items.every((item) => item.listRank >= 1 && item.listRank <= 8));
    for (let i = 1; i < data.items.length; i += 1) {
      assert.ok(data.items[i - 1].listRank <= data.items[i].listRank);
    }

    const frank = await register('frank-priority@example.com');
    setWatchlists(frank.user.id, [
      { id: 'f-empty-1', name: 'Empty One', symbols: [] },
      { id: 'f-empty-2', name: 'Empty Two', symbols: [] },
    ]);
    fetchedNewsSymbols = [];
    const empty = await getWatchlistNews(frank.cookie);
    assert.deepEqual(empty.symbols, []);
    assert.deepEqual(empty.items, []);
    assert.equal(fetchedNewsSymbols.length, 0);
    assert.deepEqual(empty.lists.map((list) => list.slots), [0, 0]);
    assert.deepEqual(empty.lists.map((list) => list.rank), [1, 2]);
  });

  await t.test('one-list user sees exactly the same feed as before', async () => {
    const grace = await register('grace-priority@example.com');
    const symbols = Array.from({ length: 14 }, (_, index) => `G${index + 1}`);
    setAges(symbols.map((symbol, index) => [index * 7, [symbol]]));
    CUSTOM_TITLES['G2:0'] = 'G1 and G2 big news';
    setWatchlists(grace.user.id, [{ id: 'solo', name: 'My Watchlist', symbols }]);

    fetchedNewsSymbols = [];
    const data = await getWatchlistNews(grace.cookie);
    const first12 = symbols.slice(0, 12);
    assert.deepEqual(data.symbols, first12);
    assert.deepEqual(data.lists, [
      { id: 'solo', name: 'My Watchlist', rank: 1, symbolCount: 14, slots: 12, symbols: first12 },
    ]);
    assert.deepEqual([...fetchedNewsSymbols].sort(), [...first12].sort());
    assert.equal(fetchedNewsSymbols.includes('G13'), false);
    assert.equal(fetchedNewsSymbols.includes('G14'), false);

    // Old rule: merge news for the first 12 symbols, newest first, keep 40 items.
    const expected = [];
    for (const symbol of first12) {
      for (let i = 0; i < STORIES_PER_SYMBOL; i += 1) {
        expected.push({ link: storyLink(symbol, i), publishedAt: storyTime(symbol, i) });
      }
    }
    expected.sort((a, b) => b.publishedAt - a.publishedAt);
    const expectedLinks = expected.slice(0, 40).map((item) => item.link);

    assert.equal(data.items.length, 40);
    assert.deepEqual(data.items.map((item) => item.link), expectedLinks);
    for (let i = 1; i < data.items.length; i += 1) {
      assert.ok(data.items[i - 1].publishedAt > data.items[i].publishedAt, 'single-list feed stays newest first');
    }
    assert.ok(
      data.items.every((item) => item.listRank === 1 && item.watchlistName === 'My Watchlist' && item.watchlistId === 'solo')
    );
    // The single-list feed keeps the fetched ticker, even when the story names another symbol.
    const shared = data.items.find((item) => item.title === 'G1 and G2 big news');
    assert.ok(shared);
    assert.equal(shared.ticker, 'G2');
  });
});
