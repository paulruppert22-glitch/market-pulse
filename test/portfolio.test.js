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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-portfolio-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const legacyUserId = 'legacy-portfolio-user';
// Old accounts state: one watchlist array per user and no portfolio field yet.
fs.writeFileSync(
  path.join(dataDir, 'state.json'),
  JSON.stringify(
    {
      version: 2,
      users: [
        {
          id: legacyUserId,
          email: 'legacy-portfolio@example.com',
          passwordHash: 'scrypt$32768$8$1$legacy$hash',
          createdAt: 1700000000000,
        },
      ],
      sessions: [],
      userStates: {
        [legacyUserId]: {
          watchlist: ['AAPL', 'MSFT'],
          alerts: [],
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
const { app } = await import('../server/index.js');
const { setOcrRecognizer } = await import('../server/ocr.js');
const { parseHoldingsFromText, parseNumberToken, findDatesInText } = await import('../server/portfolioParser.js');
const { buildPortfolioOverview } = await import('../server/holdings.js');

const originalFetch = globalThis.fetch;
const chart1d = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'chart-aapl-1d.json'), 'utf8'));

// Fake live prices used by the Yahoo fixture stub.
const PRICES = {
  AAPL: { price: 230, prev: 220 },
  MSFT: { price: 420, prev: 410 },
  NVDA: { price: 150, prev: 145 },
  SPY: { price: 600, prev: 590 },
  'BTC-USD': { price: 95000, prev: 94000 },
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const TRADE_REPUBLIC_TEXT = `Depotübersicht
Apple Inc.
AAPL
2,38095 Stück
210,00 €
Kaufdatum 01.12.2026

Microsoft Corp.
MSFT
3,5 Stück
410,25 €
01.11.2026
`;

const ROBINHOOD_TEXT = `Investing
Apple
AAPL
2.38095 shares
$210.00
Average cost
Bought Dec 1, 2026
$500.00 total invested

Bitcoin
BTC-USD
0.015 BTC
$95,000.00
Today's return +$12.30
`;

const SCALABLE_TEXT = `Scalable Capital
Positions
Name          Quantity      Avg. price     Date
SAP SE        SAP           12,5           180,40 €   15.03.2026
Siemens AG    SIE.DE        4             210,10 €   20.02.2026
`;

function closeTo(actual, expected, epsilon = 1e-6, label = '') {
  assert.equal(typeof actual, 'number', `${label} should be a number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: expected ${expected}, got ${actual}`);
}

function installYahooFixture() {
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (
      (url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com') &&
      /^\/v8\/finance\/chart\/[^/]+$/.test(url.pathname)
    ) {
      const symbol = decodeURIComponent(url.pathname.match(/^\/v8\/finance\/chart\/([^/]+)$/)[1]).toUpperCase();
      const preset = PRICES[symbol];
      if (!preset) {
        return new Response(JSON.stringify({ chart: { result: null, error: { description: 'No data' } } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      const doc = structuredClone(chart1d);
      const meta = doc.chart.result[0].meta;
      meta.symbol = symbol;
      meta.regularMarketPrice = preset.price;
      meta.chartPreviousClose = preset.prev;
      meta.previousClose = preset.prev;
      meta.longName = `${symbol} Test Company`;
      meta.shortName = `${symbol} Test Company`;
      return new Response(JSON.stringify(doc), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    // No CNBC fallback in tests: unknown symbols fail cleanly and have no live price.
    throw new Error(`Unexpected external request in portfolio test: ${url.href}`);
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

function tomorrowUtc() {
  const date = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

// ---------------------------------------------------------------------------
// Pure parsing and math tests (no server needed)
// ---------------------------------------------------------------------------
test('Portfolio parsing: US and German numbers, dates, and broker layouts', async (t) => {
  await t.test('parses US and German number formats and currency signs', () => {
    assert.equal(parseNumberToken('1.234,56'), 1234.56);
    assert.equal(parseNumberToken('1,234.56'), 1234.56);
    assert.equal(parseNumberToken('$1,234.56'), 1234.56);
    assert.equal(parseNumberToken('1.234,56 €'), 1234.56);
    assert.equal(parseNumberToken('2,38095'), 2.38095);
    assert.equal(parseNumberToken('2.38095'), 2.38095);
    assert.equal(parseNumberToken('210,00 €'), 210);
    assert.equal(parseNumberToken('0,015'), 0.015);
    assert.equal(parseNumberToken('1 234,56 €'), 1234.56);
    assert.equal(parseNumberToken('abc'), null);
    assert.equal(parseNumberToken('-5'), null);
    assert.equal(parseNumberToken(''), null);
  });

  await t.test('parses dates in several formats and rejects future or impossible dates', () => {
    const today = '2026-12-22';
    const first = (text) => findDatesInText(text, today)[0]?.iso || null;
    assert.equal(first('2026-12-01'), '2026-12-01');
    assert.equal(first('01.12.2026'), '2026-12-01');
    assert.equal(first('12/01/2026'), '2026-12-01');
    assert.equal(first('25/11/2026'), '2026-11-25');
    assert.equal(first('1 Dec 2026'), '2026-12-01');
    assert.equal(first('Dec 1, 2026'), '2026-12-01');
    assert.equal(first('1. Dezember 2026'), '2026-12-01');
    assert.equal(first('23.12.2026'), null, 'future date is rejected');
    assert.equal(first('31.02.2026'), null, 'impossible date is rejected');
    assert.equal(first('2026-02-31'), null);
  });

  await t.test('reads Trade Republic style rows with German numbers', () => {
    const rows = parseHoldingsFromText(TRADE_REPUBLIC_TEXT, { today: '2026-12-22' });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].symbol, 'AAPL');
    assert.equal(rows[0].name, 'Apple');
    assert.equal(rows[0].quantity, 2.38095);
    assert.equal(rows[0].buyPrice, 210);
    assert.equal(rows[0].buyDate, '2026-12-01');
    assert.equal(rows[1].symbol, 'MSFT');
    assert.equal(rows[1].quantity, 3.5);
    assert.equal(rows[1].buyPrice, 410.25);
    assert.equal(rows[1].buyDate, '2026-11-01');
  });

  await t.test('reads Robinhood style rows with dollar prices and crypto', () => {
    const rows = parseHoldingsFromText(ROBINHOOD_TEXT, { today: '2026-12-22' });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].symbol, 'AAPL');
    assert.equal(rows[0].quantity, 2.38095);
    assert.equal(rows[0].buyPrice, 210);
    assert.equal(rows[0].buyDate, '2026-12-01');
    assert.equal(rows[1].symbol, 'BTC-USD');
    assert.equal(rows[1].quantity, 0.015);
    assert.equal(rows[1].buyPrice, 95000);
    assert.equal(rows[1].buyDate, null, 'no buy date in the screenshot stays blank');
  });

  await t.test('reads Scalable Capital style tables and ignores table headers', () => {
    const rows = parseHoldingsFromText(SCALABLE_TEXT, { today: '2026-12-22' });
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((row) => [row.symbol, row.quantity, row.buyPrice, row.buyDate]),
      [
        ['SAP', 12.5, 180.4, '2026-03-15'],
        ['SIE.DE', 4, 210.1, '2026-02-20'],
      ]
    );
  });

  await t.test('reads a general ticker quantity price date table', () => {
    const rows = parseHoldingsFromText(
      `Portfolio
Ticker Quantity Price Date
AAPL 10 200.00 2026-01-15
MSFT 2.5 400.00 2026-02-01
NVDA 5 120 2026-03-10`,
      { today: '2026-12-22' }
    );
    assert.deepEqual(
      rows.map((row) => [row.symbol, row.quantity, row.buyPrice, row.buyDate]),
      [
        ['AAPL', 10, 200, '2026-01-15'],
        ['MSFT', 2.5, 400, '2026-02-01'],
        ['NVDA', 5, 120, '2026-03-10'],
      ]
    );
    assert.equal(rows[0].name, '', 'the table header is not used as a name');
  });

  await t.test('leaves unclear fields blank instead of guessing', () => {
    const rows = parseHoldingsFromText(
      `Apple Inc.
AAPL
2.38095 shares`,
      { today: '2026-12-22' }
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].symbol, 'AAPL');
    assert.equal(rows[0].quantity, 2.38095);
    assert.equal(rows[0].buyPrice, null, 'missing price stays blank');
    assert.equal(rows[0].buyDate, null, 'missing date stays blank');
  });

  await t.test('keeps a name hint with a blank symbol for unknown companies', () => {
    const rows = parseHoldingsFromText(
      `Mystery Corp
1.5 shares
$10.00`,
      { today: '2026-12-22' }
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].symbol, '');
    assert.equal(rows[0].name, 'Mystery Corp');
    assert.equal(rows[0].quantity, 1.5);
    assert.equal(rows[0].buyPrice, 10);
  });

  await t.test('returns no rows for text without holdings', () => {
    assert.deepEqual(parseHoldingsFromText('Welcome back\nYour portfolio is empty\nAdd holding', { today: '2026-12-22' }), []);
    assert.deepEqual(parseHoldingsFromText('', { today: '2026-12-22' }), []);
    assert.deepEqual(parseHoldingsFromText('   \n  ', { today: '2026-12-22' }), []);
  });
});

test('Portfolio math: overview totals, allocation, today change, and missing prices', async (t) => {
  const holdings = [
    { id: 'h1', symbol: 'AAPL', quantity: 10, buyPrice: 200, buyDate: '2026-01-15', note: '', broker: '', createdAt: 1, updatedAt: 1 },
    { id: 'h2', symbol: 'MSFT', quantity: 2, buyPrice: 400, buyDate: '2026-02-01', note: '', broker: '', createdAt: 1, updatedAt: 1 },
    { id: 'h3', symbol: 'NOPE', quantity: 5, buyPrice: 10, buyDate: '2026-03-01', note: '', broker: '', createdAt: 1, updatedAt: 1 },
  ];
  const quotes = new Map([
    ['AAPL', { symbol: 'AAPL', name: 'Apple Inc.', price: 230, previousClose: 220, change: 10, changePercent: (10 / 220) * 100, source: 'Yahoo Finance' }],
    ['MSFT', { symbol: 'MSFT', name: 'Microsoft', price: 420, previousClose: 410, change: 10, changePercent: (10 / 410) * 100, source: 'Yahoo Finance' }],
  ]);

  await t.test('empty portfolio gives zero totals and no crash', () => {
    const empty = buildPortfolioOverview([], new Map(), { now: 123 });
    assert.equal(empty.summary.totalCurrentValue, 0);
    assert.equal(empty.summary.totalInvested, 0);
    assert.equal(empty.summary.totalProfitLoss, 0);
    assert.equal(empty.summary.totalProfitLossPercent, null);
    assert.equal(empty.summary.todayChange, 0);
    assert.equal(empty.summary.todayChangePercent, null);
    assert.equal(empty.summary.holdingCount, 0);
    assert.equal(empty.summary.excludedCount, 0);
    assert.deepEqual(empty.holdings, []);
    assert.deepEqual(empty.missing, []);
    assert.equal(empty.updatedAt, 123);
    assert.equal(empty.refreshMs, 5000);
  });

  await t.test('computes row values, totals, allocations, and today change', () => {
    const overview = buildPortfolioOverview(holdings, quotes);
    const [aapl, msft, nope] = overview.holdings;

    assert.equal(aapl.priceAvailable, true);
    assert.equal(aapl.price, 230);
    assert.equal(aapl.currentValue, 2300);
    assert.equal(aapl.invested, 2000);
    assert.equal(aapl.profitLoss, 300);
    closeTo(aapl.profitLossPercent, 15, 1e-9, 'AAPL profit %');
    assert.equal(aapl.todayChange, 100);
    closeTo(aapl.allocationPercent, (2300 / 3140) * 100, 1e-9, 'AAPL allocation');

    assert.equal(msft.currentValue, 840);
    assert.equal(msft.invested, 800);
    assert.equal(msft.profitLoss, 40);
    closeTo(msft.profitLossPercent, 5, 1e-9, 'MSFT profit %');
    assert.equal(msft.todayChange, 20);
    closeTo(msft.allocationPercent, (840 / 3140) * 100, 1e-9, 'MSFT allocation');

    assert.equal(nope.priceAvailable, false);
    assert.equal(nope.price, null);
    assert.equal(nope.currentValue, null);
    assert.equal(nope.profitLoss, null);
    assert.equal(nope.allocationPercent, null);
    assert.equal(nope.message, 'No price right now');

    const summary = overview.summary;
    assert.equal(summary.totalCurrentValue, 3140);
    assert.equal(summary.totalInvested, 2800);
    assert.equal(summary.totalProfitLoss, 340);
    closeTo(summary.totalProfitLossPercent, (340 / 2800) * 100, 1e-9, 'total profit %');
    assert.equal(summary.todayChange, 120);
    closeTo(summary.todayChangePercent, (120 / 3020) * 100, 1e-9, 'today %');
    assert.equal(summary.holdingCount, 3);
    assert.equal(summary.pricedCount, 2);
    assert.equal(summary.excludedCount, 1);
    assert.equal(summary.currency, 'USD');
    assert.deepEqual(overview.missing, [{ id: 'h3', symbol: 'NOPE' }]);
    closeTo(aapl.allocationPercent + msft.allocationPercent, 100, 1e-9, 'allocations add to 100');
  });

  await t.test('values change when prices change', () => {
    const nextQuotes = new Map(quotes);
    nextQuotes.set('AAPL', { ...quotes.get('AAPL'), price: 240, change: 20 });
    const overview = buildPortfolioOverview(holdings, nextQuotes);
    assert.equal(overview.holdings[0].currentValue, 2400);
    assert.equal(overview.holdings[0].profitLoss, 400);
    assert.equal(overview.summary.totalCurrentValue, 3240);
    assert.equal(overview.summary.totalProfitLoss, 440);
    assert.equal(overview.summary.todayChange, 220);
  });

  await t.test('all holdings without a price are excluded and totals stay zero', () => {
    const overview = buildPortfolioOverview([holdings[2]], new Map());
    assert.equal(overview.summary.totalCurrentValue, 0);
    assert.equal(overview.summary.totalInvested, 0);
    assert.equal(overview.summary.totalProfitLossPercent, null);
    assert.equal(overview.summary.todayChangePercent, null);
    assert.equal(overview.summary.excludedCount, 1);
    assert.equal(overview.missing.length, 1);
    assert.equal(overview.holdings[0].message, 'No price right now');
  });
});

// ---------------------------------------------------------------------------
// HTTP integration tests
// ---------------------------------------------------------------------------
test('Portfolio API: holdings, overview, isolation, screenshots, and auth', async (t) => {
  installYahooFixture();
  setOcrRecognizer(null);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  function request(method, route, { body, cookie, headers = {}, rawBody } = {}) {
    return new Promise((resolve, reject) => {
      const payload = rawBody !== undefined ? rawBody : body === undefined ? null : JSON.stringify(body);
      const requestHeaders = {
        ...(rawBody === undefined && payload !== null
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      };
      if (payload !== null && requestHeaders['Content-Length'] === undefined) {
        requestHeaders['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = http.request(
        { host: '127.0.0.1', port, path: route, method, headers: requestHeaders },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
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

  function pngBuffer(size = 64) {
    return Buffer.concat([PNG_SIGNATURE, Buffer.alloc(Math.max(0, size - PNG_SIGNATURE.length), 0x01)]);
  }

  t.after(() => {
    setOcrRecognizer(null);
    globalThis.fetch = originalFetch;
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  let alice = null;
  let bob = null;
  let carol = null;
  let aaplLotId = '';
  let secondLotId = '';
  let spyLotId = '';

  await t.test('old accounts get an empty portfolio and keep their watchlist', () => {
    const stored = readStateFile();
    const saved = stored.userStates[legacyUserId];
    assert.deepEqual(saved.portfolio, []);
    assert.equal(saved.watchlists.length, 1);
    assert.deepEqual(saved.watchlists[0].symbols, ['AAPL', 'MSFT']);
  });

  await t.test('portfolio routes return 401 without a session', async () => {
    const routes = [
      ['GET', '/api/portfolio'],
      ['GET', '/api/portfolio/overview'],
      ['POST', '/api/portfolio', { symbol: 'AAPL', quantity: 1, buyPrice: 10, buyDate: '2026-01-01' }],
      ['POST', '/api/portfolio/import', { rows: [{ symbol: 'AAPL', quantity: 1, buyPrice: 10, buyDate: '2026-01-01' }] }],
      ['POST', '/api/portfolio/import/screenshot', { image: 'x' }],
      ['PUT', '/api/portfolio/some-id', { quantity: 2 }],
      ['DELETE', '/api/portfolio/some-id'],
    ];
    for (const [method, route, body] of routes) {
      const res = await request(method, route, { body });
      assert.equal(res.status, 401, `${method} ${route} should require a session`);
      assert.equal(res.data.error, 'Sign in to continue.');
    }
  });

  await t.test('new users start with an empty portfolio', async () => {
    alice = await register('alice-portfolio@example.com', 'Alice-portfolio-123');
    bob = await register('bob-portfolio@example.com', 'Bob-portfolio-123');
    carol = await register('carol-portfolio@example.com', 'Carol-portfolio-123');

    const list = await request('GET', '/api/portfolio', { cookie: alice.cookie });
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.holdings, []);

    const overview = await request('GET', '/api/portfolio/overview', { cookie: alice.cookie });
    assert.equal(overview.status, 200);
    assert.equal(overview.data.holdings.length, 0);
    assert.equal(overview.data.summary.totalCurrentValue, 0);
    assert.equal(overview.data.summary.holdingCount, 0);
    assert.equal(overview.data.refreshMs, 5000);
  });

  await t.test('adds a holding by shares and saves it in state.json', async () => {
    const res = await request('POST', '/api/portfolio', {
      cookie: alice.cookie,
      body: {
        symbol: 'aapl',
        quantity: 10,
        buyPrice: 200,
        buyDate: '2026-01-15',
        note: 'Core holding',
        broker: 'Robinhood',
      },
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.holding.symbol, 'AAPL');
    assert.equal(res.data.holding.quantity, 10);
    assert.equal(res.data.holding.buyPrice, 200);
    assert.equal(res.data.holding.buyDate, '2026-01-15');
    assert.equal(res.data.holding.note, 'Core holding');
    assert.equal(res.data.holding.broker, 'Robinhood');
    assert.equal(typeof res.data.holding.id, 'string');
    aaplLotId = res.data.holding.id;

    const stored = readStateFile();
    const saved = stored.userStates[alice.user.id].portfolio;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, aaplLotId);
    assert.equal(saved[0].symbol, 'AAPL');
    assert.equal(saved[0].quantity, 10);
    assert.equal(saved[0].buyPrice, 200);
    const files = fs.readdirSync(dataDir);
    assert.equal(files.some((name) => name.endsWith('.tmp')), false, 'no temp files stay in the data folder');
  });

  await t.test('adds a holding by amount invested and works out the quantity', async () => {
    const res = await request('POST', '/api/portfolio', {
      cookie: alice.cookie,
      body: {
        symbol: 'AAPL',
        mode: 'amount',
        amount: 500,
        buyPrice: 210,
        buyDate: '2026-12-01',
      },
    });
    assert.equal(res.status, 201);
    closeTo(res.data.holding.quantity, 500 / 210, 1e-7, 'quantity from amount');
    assert.equal(res.data.holding.quantity, 2.38095238);
    assert.equal(res.data.holding.buyPrice, 210);
    assert.equal(res.data.holdings.length, 2, 'the same symbol is kept as a second lot');
    secondLotId = res.data.holding.id;

    const stored = readStateFile();
    const saved = stored.userStates[alice.user.id].portfolio;
    assert.equal(saved.length, 2);
    assert.equal(saved[1].quantity, 2.38095238);

    // German and US formatted strings are accepted too.
    const spy = await request('POST', '/api/portfolio', {
      cookie: alice.cookie,
      body: { symbol: 'SPY', mode: 'amount', amount: '1,234.56', buyPrice: '600,00', buyDate: '2026-06-01' },
    });
    assert.equal(spy.status, 201);
    closeTo(spy.data.holding.quantity, 1234.56 / 600, 1e-7, 'SPY quantity');
    spyLotId = spy.data.holding.id;
  });

  await t.test('rejects bad input with clear messages', async () => {
    const base = { symbol: 'AAPL', quantity: 1, buyPrice: 10, buyDate: '2026-01-01' };
    const cases = [
      [{ ...base, symbol: '' }, /valid ticker symbol/i],
      [{ ...base, symbol: 'AAPL!!' }, /valid ticker symbol/i],
      [{ ...base, quantity: 0 }, /quantity greater than 0/i],
      [{ ...base, quantity: -2 }, /quantity greater than 0/i],
      [{ ...base, quantity: 'abc' }, /quantity greater than 0/i],
      [{ ...base, quantity: undefined }, /quantity greater than 0/i],
      [{ ...base, buyPrice: 0 }, /buy price per share greater than 0/i],
      [{ ...base, buyPrice: -5 }, /buy price per share greater than 0/i],
      [{ ...base, buyPrice: undefined }, /buy price per share greater than 0/i],
      [{ ...base, mode: 'amount', amount: 0 }, /amount you invested/i],
      [{ ...base, mode: 'amount', amount: undefined }, /amount you invested/i],
      [{ ...base, buyDate: undefined }, /buy date/i],
      [{ ...base, buyDate: '2026-13-40' }, /valid buy date/i],
      [{ ...base, buyDate: '12/01/2026' }, /valid buy date/i],
      [{ ...base, buyDate: tomorrowUtc() }, /cannot be in the future/i],
      [{ ...base, note: 'x'.repeat(201) }, /Note must be 200/i],
      [{ ...base, broker: 123 }, /Broker name must be text/i],
    ];
    for (const [body, pattern] of cases) {
      const res = await request('POST', '/api/portfolio', { cookie: alice.cookie, body });
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body).slice(0, 90)}`);
      assert.match(res.data.error, pattern);
    }
    const list = await request('GET', '/api/portfolio', { cookie: alice.cookie });
    assert.equal(list.data.holdings.length, 3, 'bad input never adds holdings');
  });

  await t.test('edits a holding, including switching to the amount mode', async () => {
    const edited = await request('PUT', `/api/portfolio/${aaplLotId}`, {
      cookie: alice.cookie,
      body: {
        symbol: 'AAPL',
        mode: 'shares',
        quantity: 12,
        buyPrice: 190,
        buyDate: '2025-12-01',
        note: 'Updated note',
        broker: '',
      },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.holding.id, aaplLotId);
    assert.equal(edited.data.holding.quantity, 12);
    assert.equal(edited.data.holding.buyPrice, 190);
    assert.equal(edited.data.holding.buyDate, '2025-12-01');
    assert.equal(edited.data.holding.note, 'Updated note');
    assert.equal(edited.data.holding.broker, '');
    assert.ok(edited.data.holding.updatedAt >= edited.data.holding.createdAt);

    // Partial edit keeps the other fields.
    const partial = await request('PUT', `/api/portfolio/${aaplLotId}`, {
      cookie: alice.cookie,
      body: { note: 'Only the note changed' },
    });
    assert.equal(partial.status, 200);
    assert.equal(partial.data.holding.note, 'Only the note changed');
    assert.equal(partial.data.holding.quantity, 12);
    assert.equal(partial.data.holding.buyPrice, 190);

    // Amount mode on edit replaces the quantity.
    const byAmount = await request('PUT', `/api/portfolio/${aaplLotId}`, {
      cookie: alice.cookie,
      body: { symbol: 'AAPL', mode: 'amount', amount: 600, buyPrice: 200, buyDate: '2026-01-15' },
    });
    assert.equal(byAmount.status, 200);
    assert.equal(byAmount.data.holding.quantity, 3);
    assert.equal(byAmount.data.holding.buyPrice, 200);

    const stored = readStateFile().userStates[alice.user.id].portfolio;
    assert.equal(stored.find((item) => item.id === aaplLotId).quantity, 3);
    assert.equal(stored.find((item) => item.id === aaplLotId).note, 'Only the note changed');

    const invalid = await request('PUT', `/api/portfolio/${aaplLotId}`, {
      cookie: alice.cookie,
      body: { quantity: -1 },
    });
    assert.equal(invalid.status, 400);
    assert.match(invalid.data.error, /quantity greater than 0/i);
    const unchanged = await request('GET', '/api/portfolio', { cookie: alice.cookie });
    assert.equal(unchanged.data.holdings.find((item) => item.id === aaplLotId).quantity, 3);

    const missing = await request('PUT', '/api/portfolio/does-not-exist', {
      cookie: alice.cookie,
      body: { quantity: 2 },
    });
    assert.equal(missing.status, 404);
    assert.match(missing.data.error, /Holding not found/i);
  });

  await t.test('deletes a holding and returns 404 for a second delete', async () => {
    const res = await request('DELETE', `/api/portfolio/${spyLotId}`, { cookie: alice.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.data.deleted, true);
    assert.equal(res.data.id, spyLotId);
    assert.equal(res.data.holdings.length, 2);

    const again = await request('DELETE', `/api/portfolio/${spyLotId}`, { cookie: alice.cookie });
    assert.equal(again.status, 404);
    assert.match(again.data.error, /Holding not found/i);

    const stored = readStateFile().userStates[alice.user.id].portfolio;
    assert.equal(stored.some((item) => item.id === spyLotId), false);
    spyLotId = '';
  });

  await t.test('two users cannot see or change each other holdings', async () => {
    const bobList = await request('GET', '/api/portfolio', { cookie: bob.cookie });
    assert.equal(bobList.status, 200);
    assert.deepEqual(bobList.data.holdings, []);

    const bobOverview = await request('GET', '/api/portfolio/overview', { cookie: bob.cookie });
    assert.equal(bobOverview.status, 200);
    assert.equal(bobOverview.data.holdings.length, 0);
    assert.equal(bobOverview.data.summary.totalCurrentValue, 0);

    const hijackEdit = await request('PUT', `/api/portfolio/${aaplLotId}`, {
      cookie: bob.cookie,
      body: { quantity: 999 },
    });
    assert.equal(hijackEdit.status, 404);
    assert.match(hijackEdit.data.error, /Holding not found/i);

    const hijackDelete = await request('DELETE', `/api/portfolio/${secondLotId}`, { cookie: bob.cookie });
    assert.equal(hijackDelete.status, 404);
    assert.match(hijackDelete.data.error, /Holding not found/i);

    const aliceList = await request('GET', '/api/portfolio', { cookie: alice.cookie });
    assert.equal(aliceList.data.holdings.length, 2);
    assert.equal(aliceList.data.holdings.find((item) => item.id === aaplLotId).quantity, 3);
    assert.ok(aliceList.data.holdings.some((item) => item.id === secondLotId));

    const bobAdd = await request('POST', '/api/portfolio', {
      cookie: bob.cookie,
      body: { symbol: 'MSFT', quantity: 2, buyPrice: 400, buyDate: '2026-02-01' },
    });
    assert.equal(bobAdd.status, 201);
    const bobFields = ['symbol', 'quantity', 'buyPrice', 'buyDate'];
    const bobAfter = await request('GET', '/api/portfolio', { cookie: bob.cookie });
    assert.equal(bobAfter.data.holdings.length, 1);
    for (const field of bobFields) {
      assert.notEqual(bobAfter.data.holdings[0][field], undefined);
    }
    const aliceAfter = await request('GET', '/api/portfolio', { cookie: alice.cookie });
    assert.equal(aliceAfter.data.holdings.length, 2, 'Bob adding a holding does not change Alice');

    const stored = readStateFile();
    assert.equal(stored.userStates[bob.user.id].portfolio.length, 1);
    assert.equal(stored.userStates[alice.user.id].portfolio.length, 2);
  });

  await t.test('overview uses live quotes, leaves missing prices out of totals, and updates after edits', async () => {
    const add = async (body) => {
      const res = await request('POST', '/api/portfolio', { cookie: carol.cookie, body });
      assert.equal(res.status, 201, `add ${body.symbol}`);
      return res.data.holding;
    };
    const aapl = await add({ symbol: 'AAPL', quantity: 10, buyPrice: 200, buyDate: '2026-01-15' });
    await add({ symbol: 'MSFT', quantity: 2, buyPrice: 400, buyDate: '2026-02-01' });
    const nope = await add({ symbol: 'NOPE', quantity: 5, buyPrice: 10, buyDate: '2026-03-01' });

    const res = await request('GET', '/api/portfolio/overview', { cookie: carol.cookie });
    assert.equal(res.status, 200);
    const { holdings, summary, missing } = res.data;
    assert.equal(holdings.length, 3);
    const [aaplRow, msftRow, nopeRow] = holdings;

    assert.equal(aaplRow.symbol, 'AAPL');
    assert.equal(aaplRow.name, 'AAPL Test Company');
    assert.equal(aaplRow.priceAvailable, true);
    assert.equal(aaplRow.price, 230);
    assert.equal(aaplRow.currentValue, 2300);
    assert.equal(aaplRow.invested, 2000);
    assert.equal(aaplRow.profitLoss, 300);
    closeTo(aaplRow.profitLossPercent, 15, 1e-9, 'AAPL profit %');
    assert.equal(aaplRow.todayChange, 100);
    closeTo(aaplRow.allocationPercent, (2300 / 3140) * 100, 1e-9, 'AAPL allocation');

    assert.equal(msftRow.symbol, 'MSFT');
    assert.equal(msftRow.price, 420);
    assert.equal(msftRow.currentValue, 840);
    assert.equal(msftRow.invested, 800);
    assert.equal(msftRow.profitLoss, 40);
    closeTo(msftRow.profitLossPercent, 5, 1e-9, 'MSFT profit %');
    closeTo(msftRow.allocationPercent, (840 / 3140) * 100, 1e-9, 'MSFT allocation');

    assert.equal(nopeRow.symbol, 'NOPE');
    assert.equal(nopeRow.priceAvailable, false);
    assert.equal(nopeRow.price, null);
    assert.equal(nopeRow.currentValue, null);
    assert.equal(nopeRow.allocationPercent, null);
    assert.equal(nopeRow.message, 'No price right now');
    assert.deepEqual(missing, [{ id: nope.id, symbol: 'NOPE' }]);

    assert.equal(summary.totalCurrentValue, 3140);
    assert.equal(summary.totalInvested, 2800);
    assert.equal(summary.totalProfitLoss, 340);
    closeTo(summary.totalProfitLossPercent, (340 / 2800) * 100, 1e-9, 'total profit %');
    assert.equal(summary.todayChange, 120);
    closeTo(summary.todayChangePercent, (120 / 3020) * 100, 1e-9, 'today %');
    assert.equal(summary.holdingCount, 3);
    assert.equal(summary.pricedCount, 2);
    assert.equal(summary.excludedCount, 1);
    assert.equal(res.data.refreshMs, 5000);

    // Delete the no-price holding: the note and exclusion disappear.
    const removed = await request('DELETE', `/api/portfolio/${nope.id}`, { cookie: carol.cookie });
    assert.equal(removed.status, 200);
    const after = await request('GET', '/api/portfolio/overview', { cookie: carol.cookie });
    assert.equal(after.data.holdings.length, 2);
    assert.equal(after.data.summary.excludedCount, 0);
    assert.deepEqual(after.data.missing, []);
    assert.equal(after.data.summary.totalCurrentValue, 3140);
    const allocations = after.data.holdings.map((row) => row.allocationPercent);
    closeTo(allocations[0] + allocations[1], 100, 1e-9, 'allocations add to 100');

    // Edit a lot to the amount mode, then add another symbol: the overview follows.
    const updated = await request('PUT', `/api/portfolio/${aapl.id}`, {
      cookie: carol.cookie,
      body: { symbol: 'AAPL', mode: 'amount', amount: 460, buyPrice: 230, buyDate: '2026-01-15' },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.holding.quantity, 2);
    await add({ symbol: 'NVDA', quantity: 1, buyPrice: 100, buyDate: '2026-04-01' });

    const next = await request('GET', '/api/portfolio/overview', { cookie: carol.cookie });
    assert.equal(next.status, 200);
    // AAPL: 2 x 230 = 460 (cost 460), MSFT: 840 (cost 800), NVDA: 150 (cost 100)
    assert.equal(next.data.summary.totalCurrentValue, 460 + 840 + 150);
    assert.equal(next.data.summary.totalInvested, 460 + 800 + 100);
    assert.equal(next.data.summary.holdingCount, 3);
    assert.equal(next.data.summary.pricedCount, 3);
    assert.equal(next.data.summary.excludedCount, 0);
  });

  await t.test('bulk import validates every row before saving any', async () => {
    const before = await request('GET', '/api/portfolio', { cookie: carol.cookie });
    const countBefore = before.data.holdings.length;

    const empty = await request('POST', '/api/portfolio/import', { cookie: carol.cookie, body: { rows: [] } });
    assert.equal(empty.status, 400);
    assert.match(empty.data.error, /at least one holding/i);

    const tooMany = await request('POST', '/api/portfolio/import', {
      cookie: carol.cookie,
      body: { rows: Array.from({ length: 51 }, () => ({ symbol: 'AAPL', quantity: 1, buyPrice: 10, buyDate: '2026-01-01' })) },
    });
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.data.error, /up to 50/i);

    const badRow = await request('POST', '/api/portfolio/import', {
      cookie: carol.cookie,
      body: {
        rows: [
          { symbol: 'MSFT', quantity: 1.5, buyPrice: 410, buyDate: '2026-02-01' },
          { symbol: 'AAPL', quantity: 1, buyPrice: 210, buyDate: '2099-01-01' },
        ],
      },
    });
    assert.equal(badRow.status, 400);
    assert.match(badRow.data.error, /^Row 2: /);
    assert.match(badRow.data.error, /future/i);
    const unchanged = await request('GET', '/api/portfolio', { cookie: carol.cookie });
    assert.equal(unchanged.data.holdings.length, countBefore, 'a failed import saves nothing');

    const good = await request('POST', '/api/portfolio/import', {
      cookie: carol.cookie,
      body: {
        rows: [
          { symbol: 'MSFT', quantity: 1.5, buyPrice: 410, buyDate: '2026-02-01' },
          { symbol: 'BTC-USD', mode: 'amount', amount: 1000, buyPrice: 95000, buyDate: '2026-03-01' },
        ],
      },
    });
    assert.equal(good.status, 201);
    assert.equal(good.data.added, 2);
    assert.equal(good.data.holdings.length, countBefore + 2);
    const btc = good.data.addedHoldings.find((item) => item.symbol === 'BTC-USD');
    closeTo(btc.quantity, 1000 / 95000, 1e-8, 'BTC quantity from amount');
  });

  await t.test('screenshot import reads rows, saves nothing, and shows the raw text', async () => {
    const before = await request('GET', '/api/portfolio', { cookie: carol.cookie });
    const countBefore = before.data.holdings.length;

    setOcrRecognizer(async () => TRADE_REPUBLIC_TEXT);
    const res = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: pngBuffer(),
      headers: { 'Content-Type': 'image/png' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.message, null);
    assert.match(res.data.rawText, /Depotübersicht/);
    assert.equal(res.data.rows.length, 2);
    assert.deepEqual(
      res.data.rows.map((row) => [row.symbol, row.quantity, row.buyPrice, row.buyDate]),
      [
        ['AAPL', 2.38095, 210, '2026-12-01'],
        ['MSFT', 3.5, 410.25, '2026-11-01'],
      ]
    );

    const afterPreview = await request('GET', '/api/portfolio', { cookie: carol.cookie });
    assert.equal(afterPreview.data.holdings.length, countBefore, 'preview rows are not saved before confirm');

    // JPEG header bytes are accepted as well.
    const jpegRes = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 0x11)]),
      headers: { 'Content-Type': 'image/jpeg' },
    });
    assert.equal(jpegRes.status, 200);

    // Confirm the preview rows with the bulk import route.
    const confirmed = await request('POST', '/api/portfolio/import', {
      cookie: carol.cookie,
      body: {
        rows: res.data.rows.map((row) => ({
          symbol: row.symbol,
          quantity: row.quantity,
          buyPrice: row.buyPrice,
          buyDate: row.buyDate,
        })),
      },
    });
    assert.equal(confirmed.status, 201);
    assert.equal(confirmed.data.added, 2);
    assert.equal(confirmed.data.holdings.length, countBefore + 2);

    // Rows with blank fields are rejected until the user fills them in.
    setOcrRecognizer(async () => 'Apple Inc.\nAAPL\n2.38095 shares');
    const blank = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: pngBuffer(),
      headers: { 'Content-Type': 'image/png' },
    });
    assert.equal(blank.status, 200);
    assert.equal(blank.data.rows[0].symbol, 'AAPL');
    assert.equal(blank.data.rows[0].buyPrice, null);
    assert.equal(blank.data.rows[0].buyDate, null);
    const confirmBlank = await request('POST', '/api/portfolio/import', {
      cookie: carol.cookie,
      body: { rows: [{ symbol: 'AAPL', quantity: 2.38095, buyPrice: null, buyDate: null }] },
    });
    assert.equal(confirmBlank.status, 400);
    assert.match(confirmBlank.data.error, /^Row 1: /);

    const imageFiles = fs.readdirSync(dataDir).filter((name) => /\.(png|jpe?g|img)$/i.test(name));
    assert.deepEqual(imageFiles, [], 'the screenshot is not stored in the data folder');
  });

  await t.test('screenshot import handles unreadable text, OCR errors, and bad files', async () => {
    setOcrRecognizer(async () => 'Welcome back\nYour portfolio is empty\nAdd holding');
    const unreadable = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: pngBuffer(),
      headers: { 'Content-Type': 'image/png' },
    });
    assert.equal(unreadable.status, 200);
    assert.deepEqual(unreadable.data.rows, []);
    assert.match(unreadable.data.message, /could not read any holdings/i);
    assert.match(unreadable.data.rawText, /Welcome back/);

    setOcrRecognizer(async () => {
      throw new Error('OCR failed');
    });
    const failed = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: pngBuffer(),
      headers: { 'Content-Type': 'image/png' },
    });
    assert.equal(failed.status, 502);
    assert.match(failed.data.error, /could not be read/i);

    setOcrRecognizer(async () => TRADE_REPUBLIC_TEXT);
    const wrongType = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: Buffer.from('hello world'),
      headers: { 'Content-Type': 'text/plain' },
    });
    assert.equal(wrongType.status, 400);
    assert.match(wrongType.data.error, /PNG or JPG/i);

    const gifType = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: Buffer.from('GIF89a fake'),
      headers: { 'Content-Type': 'image/gif' },
    });
    assert.equal(gifType.status, 400);
    assert.match(gifType.data.error, /PNG or JPG/i);

    const fakePng = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: Buffer.from('this is not an image at all'),
      headers: { 'Content-Type': 'image/png' },
    });
    assert.equal(fakePng.status, 400);
    assert.match(fakePng.data.error, /not a PNG or JPG image/i);

    const empty = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: Buffer.alloc(0),
      headers: { 'Content-Type': 'image/png' },
    });
    assert.equal(empty.status, 400);
    assert.match(empty.data.error, /Choose a screenshot|could not/i);

    const tooBig = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(10 * 1024 * 1024 + 16, 0x01)]);
    const big = await request('POST', '/api/portfolio/import/screenshot', {
      cookie: carol.cookie,
      rawBody: tooBig,
      headers: { 'Content-Type': 'image/png' },
    });
    assert.equal(big.status, 413);
    assert.match(big.data.error, /10 MB/i);
  });

  await t.test('overview still works when live quotes are unavailable', async () => {
    // SPY has not been quoted yet, so no cached quote hides the outage.
    const dave = await register('dave-portfolio@example.com', 'Dave-portfolio-123');
    const add = await request('POST', '/api/portfolio', {
      cookie: dave.cookie,
      body: { symbol: 'SPY', quantity: 2, buyPrice: 500, buyDate: '2026-01-01' },
    });
    assert.equal(add.status, 201);
    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    const res = await request('GET', '/api/portfolio/overview', { cookie: dave.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.data.holdings.length, 1);
    assert.equal(res.data.holdings[0].priceAvailable, false);
    assert.equal(res.data.holdings[0].message, 'No price right now');
    assert.equal(res.data.summary.totalCurrentValue, 0);
    assert.equal(res.data.summary.excludedCount, 1);
    installYahooFixture();
  });
});
