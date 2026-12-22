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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-position-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const { buildPortfolioOverview, buildSymbolPositions } = await import('../server/holdings.js');
const { app } = await import('../server/index.js');

const originalFetch = globalThis.fetch;
const chart1d = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'chart-aapl-1d.json'), 'utf8'));

const PRICES = {
  NBIS: { price: 30, prev: 28, name: 'Nebius Group N.V.' },
  MSFT: { price: 420, prev: 410, name: 'Microsoft Corporation' },
  AAPL: { price: 230, prev: 220, name: 'Apple Inc.' },
};

function closeTo(actual, expected, epsilon = 1e-6, label = '') {
  assert.equal(typeof actual, 'number', `${label} should be a number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: expected ${expected}, got ${actual}`);
}

function holding(overrides) {
  return {
    id: `h-${overrides.symbol}-${overrides.quantity}-${overrides.buyPrice}`,
    symbol: 'NBIS',
    quantity: 1,
    buyPrice: 10,
    buyDate: '2026-11-01',
    note: '',
    broker: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function quote(symbol) {
  const preset = PRICES[symbol];
  const change = preset.price - preset.prev;
  return {
    symbol,
    name: preset.name,
    price: preset.price,
    previousClose: preset.prev,
    change,
    changePercent: (change / preset.prev) * 100,
    currency: 'USD',
    source: 'Yahoo Finance',
  };
}

test('Your position: lots of one symbol add up like the Portfolio tab', async (t) => {
  await t.test('two NBIS lots become one position with the weighted average buy price', () => {
    const holdings = [
      holding({ symbol: 'NBIS', quantity: 10, buyPrice: 20, buyDate: '2026-11-01' }),
      holding({ symbol: 'NBIS', quantity: 5, buyPrice: 50, buyDate: '2026-12-01' }),
      holding({ symbol: 'MSFT', quantity: 2, buyPrice: 400, buyDate: '2026-10-01' }),
    ];
    const quotes = new Map([
      ['NBIS', quote('NBIS')],
      ['MSFT', quote('MSFT')],
    ]);
    const overview = buildPortfolioOverview(holdings, quotes);
    const positions = overview.positions;
    assert.equal(positions.length, 2);

    const nbis = positions.find((item) => item.symbol === 'NBIS');
    assert.ok(nbis);
    assert.equal(nbis.name, 'Nebius Group N.V.');
    assert.equal(nbis.lots, 2);
    assert.equal(nbis.quantity, 15);
    assert.equal(nbis.invested, 450);
    assert.equal(nbis.avgBuyPrice, 30);
    assert.equal(nbis.priceAvailable, true);
    assert.equal(nbis.price, 30);
    assert.equal(nbis.previousClose, 28);
    assert.equal(nbis.currentValue, 450);
    assert.equal(nbis.profitLoss, 0);
    assert.equal(nbis.profitLossPercent, 0);
    assert.equal(nbis.todayChange, 30);
    closeTo(nbis.todayChangePercent, (2 / 28) * 100, 1e-9, 'NBIS today percent');
    assert.equal(nbis.message, null);
    assert.equal(nbis.source, 'Yahoo Finance');

    // The position adds up the same lot rows that the Portfolio tab shows.
    const nbisRows = overview.holdings.filter((row) => row.symbol === 'NBIS');
    assert.equal(nbisRows.length, 2);
    assert.equal(nbisRows.reduce((sum, row) => sum + row.quantity, 0), nbis.quantity);
    assert.equal(nbisRows.reduce((sum, row) => sum + row.invested, 0), nbis.invested);
    assert.equal(nbisRows.reduce((sum, row) => sum + row.currentValue, 0), nbis.currentValue);
    assert.equal(nbisRows.reduce((sum, row) => sum + row.profitLoss, 0), nbis.profitLoss);
    assert.equal(nbisRows.reduce((sum, row) => sum + row.todayChange, 0), nbis.todayChange);

    const msft = positions.find((item) => item.symbol === 'MSFT');
    assert.equal(msft.lots, 1);
    assert.equal(msft.quantity, 2);
    assert.equal(msft.invested, 800);
    assert.equal(msft.avgBuyPrice, 400);
    assert.equal(msft.currentValue, 840);
    assert.equal(msft.profitLoss, 40);
    closeTo(msft.profitLossPercent, 5, 1e-9, 'MSFT profit percent');
    assert.equal(msft.todayChange, 20);
    closeTo(msft.todayChangePercent, (10 / 410) * 100, 1e-9, 'MSFT today percent');
  });

  await t.test('fractional lots show a gain or a loss and a weighted average price', () => {
    const holdings = [
      holding({ symbol: 'NBIS', quantity: 2.5, buyPrice: 40, buyDate: '2026-11-01' }),
      holding({ symbol: 'NBIS', quantity: 1.5, buyPrice: 60, buyDate: '2026-12-01' }),
    ];
    const quotes = new Map([['NBIS', quote('NBIS')]]);
    const nbis = buildPortfolioOverview(holdings, quotes).positions[0];
    assert.equal(nbis.quantity, 4);
    assert.equal(nbis.invested, 190);
    assert.equal(nbis.avgBuyPrice, 47.5);
    assert.equal(nbis.currentValue, 120);
    assert.equal(nbis.profitLoss, -70);
    closeTo(nbis.profitLossPercent, (-70 / 190) * 100, 1e-9, 'loss percent');
    assert.equal(nbis.todayChange, 8);
    closeTo(nbis.todayChangePercent, (2 / 28) * 100, 1e-9, 'today percent');

    // A live price change moves the same position right away.
    const nextQuotes = new Map([
      ['NBIS', { ...quote('NBIS'), price: 33, change: 5, changePercent: (5 / 28) * 100 }],
    ]);
    const next = buildPortfolioOverview(holdings, nextQuotes).positions[0];
    assert.equal(next.currentValue, 132);
    assert.equal(next.profitLoss, -58);
    assert.equal(next.todayChange, 20);
    closeTo(next.todayChangePercent, (5 / 28) * 100, 1e-9, 'next today percent');
  });

  await t.test('a position without a live price keeps shares and buy data and hides live values', () => {
    const holdings = [holding({ symbol: 'NBIS', quantity: 3, buyPrice: 20 })];
    const nbis = buildPortfolioOverview(holdings, new Map()).positions[0];
    assert.equal(nbis.priceAvailable, false);
    assert.equal(nbis.lots, 1);
    assert.equal(nbis.quantity, 3);
    assert.equal(nbis.invested, 60);
    assert.equal(nbis.avgBuyPrice, 20);
    assert.equal(nbis.price, null);
    assert.equal(nbis.currentValue, null);
    assert.equal(nbis.profitLoss, null);
    assert.equal(nbis.profitLossPercent, null);
    assert.equal(nbis.todayChange, null);
    assert.equal(nbis.todayChangePercent, null);
    assert.equal(nbis.message, 'No price right now');
  });

  await t.test('today change is left out when the previous close is missing', () => {
    const holdings = [
      holding({ symbol: 'NBIS', quantity: 10, buyPrice: 20, buyDate: '2026-11-01' }),
      holding({ symbol: 'NBIS', quantity: 5, buyPrice: 50, buyDate: '2026-12-01' }),
    ];
    const quotes = new Map([
      ['NBIS', { symbol: 'NBIS', name: 'Nebius Group N.V.', price: 30, currency: 'USD', source: 'Test' }],
    ]);
    const nbis = buildPortfolioOverview(holdings, quotes).positions[0];
    assert.equal(nbis.priceAvailable, true);
    assert.equal(nbis.currentValue, 450);
    assert.equal(nbis.profitLoss, 0);
    assert.equal(nbis.todayChange, null);
    assert.equal(nbis.todayChangePercent, null);
    assert.equal(buildSymbolPositions([]).length, 0);
    assert.deepEqual(buildPortfolioOverview([], new Map()).positions, []);
  });

  await t.test('HTTP overview returns positions, keeps users apart, and drops a position after delete', async () => {
    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      const yahooHost = url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com';
      if (yahooHost && /^\/v8\/finance\/chart\/[^/]+$/.test(url.pathname)) {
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
        meta.longName = preset.name;
        meta.shortName = preset.name;
        meta.currency = 'USD';
        return new Response(JSON.stringify(doc), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected external request in position test: ${url.href}`);
    };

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
              resolve({ status: res.statusCode, setCookies: res.headers['set-cookie'] || [], data });
            });
          }
        );
        req.on('error', reject);
        if (payload !== null) req.write(payload);
        req.end();
      });
    }

    async function register(email) {
      const res = await request('POST', '/api/auth/register', {
        body: { email, password: 'Position-test-123' },
      });
      assert.equal(res.status, 201, `register ${email}`);
      const raw = res.setCookies.find((item) => item.startsWith('mp_session='));
      return raw.split(';')[0];
    }

    try {
      const anonymous = await request('GET', '/api/portfolio/overview');
      assert.equal(anonymous.status, 401);

      const alice = await register('position-alice@example.com');
      const bob = await register('position-bob@example.com');

      const lot1 = await request('POST', '/api/portfolio', {
        cookie: alice,
        body: { symbol: 'NBIS', quantity: 10, buyPrice: 20, buyDate: '2026-11-01' },
      });
      assert.equal(lot1.status, 201);
      const lot2 = await request('POST', '/api/portfolio', {
        cookie: alice,
        body: { symbol: 'NBIS', quantity: 5, buyPrice: 50, buyDate: '2026-12-01' },
      });
      assert.equal(lot2.status, 201);

      const overview = await request('GET', '/api/portfolio/overview', { cookie: alice });
      assert.equal(overview.status, 200);
      assert.equal(overview.data.holdings.length, 2);
      assert.equal(overview.data.positions.length, 1);
      const nbis = overview.data.positions[0];
      assert.equal(nbis.symbol, 'NBIS');
      assert.equal(nbis.name, 'Nebius Group N.V.');
      assert.equal(nbis.lots, 2);
      assert.equal(nbis.quantity, 15);
      assert.equal(nbis.invested, 450);
      assert.equal(nbis.avgBuyPrice, 30);
      assert.equal(nbis.priceAvailable, true);
      assert.equal(nbis.price, 30);
      assert.equal(nbis.currentValue, 450);
      assert.equal(nbis.profitLoss, 0);
      assert.equal(nbis.todayChange, 30);
      closeTo(nbis.todayChangePercent, (2 / 28) * 100, 1e-9, 'HTTP today percent');

      // Bob cannot see Alice's NBIS position.
      const bobOverview = await request('GET', '/api/portfolio/overview', { cookie: bob });
      assert.equal(bobOverview.status, 200);
      assert.deepEqual(bobOverview.data.positions, []);
      assert.deepEqual(bobOverview.data.holdings, []);

      // Delete both NBIS lots: the position is gone and the box has nothing to show.
      const list = await request('GET', '/api/portfolio', { cookie: alice });
      for (const item of list.data.holdings) {
        const removed = await request('DELETE', `/api/portfolio/${encodeURIComponent(item.id)}`, { cookie: alice });
        assert.equal(removed.status, 200);
      }
      const after = await request('GET', '/api/portfolio/overview', { cookie: alice });
      assert.equal(after.status, 200);
      assert.deepEqual(after.data.positions, []);
      assert.deepEqual(after.data.holdings, []);
    } finally {
      globalThis.fetch = originalFetch;
      server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
