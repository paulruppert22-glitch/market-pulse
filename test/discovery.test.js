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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-discovery-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const discovery = await import('../server/discovery.js');
const { normalizeSymbol } = await import('../server/yahoo.js');
const { getCnbcFallbackQuote, getCnbcSeries } = await import('../server/cnbc.js');
const { getAlertCheckMeta } = await import('../server/alerts.js');
const { app } = await import('../server/index.js');

const originalFetch = globalThis.fetch;
const chart1d = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'chart-aapl-1d.json'), 'utf8'));

const WARNING = 'Daily leverage. Value can move a lot in one day. Not for long term holding.';

const REQUIRED_LEVERAGED = {
  TQQQ: 'Nasdaq 100 3x',
  SQQQ: 'Nasdaq 100 inverse 3x',
  UPRO: 'S&P 500 3x',
  SPXU: 'S&P 500 inverse 3x',
  UDOW: 'Dow 3x',
  TNA: 'Russell 2000 3x',
  QLD: 'Nasdaq 100 2x',
  SSO: 'S&P 500 2x',
  QID: 'Nasdaq 100 inverse 2x',
  SDS: 'S&P 500 inverse 2x',
};

const REQUIRED_FACTORS = {
  MTUM: 'Momentum',
  VLUE: 'Value',
  QUAL: 'Quality',
  USMV: 'Low volatility',
  SIZE: 'Size factor',
  SCHD: 'Dividend',
  RSP: 'Equal weight S&P 500',
};

const FIXTURE_PRICES = {
  TQQQ: { price: 54.19, prev: 55.0 },
  SQQQ: { price: 39.23, prev: 39.8 },
  MTUM: { price: 67.32, prev: 66.9 },
  SCHD: { price: 34.19, prev: 33.9 },
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function closeTo(actual, expected, epsilon = 1e-6, label = '') {
  assert.equal(typeof actual, 'number', `${label} should be a number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: expected ${expected}, got ${actual}`);
}

function parseCookie(setCookies) {
  const raw = (setCookies || []).find((item) => item.startsWith('mp_session='));
  if (!raw) return '';
  const pair = raw.split(';')[0];
  return pair === 'mp_session=' ? '' : pair;
}

test('Discovery browse list and leveraged/factor fund flows', async (t) => {
  await t.test('catalog has the required leveraged, inverse and factor funds with plain labels', () => {
    const catalog = discovery.listDiscovery();
    assert.equal(catalog.leveragedWarning, WARNING);
    assert.equal(catalog.groups.length, 2);

    const [leveraged, factors] = catalog.groups;
    assert.equal(leveraged.id, 'leveraged');
    assert.equal(leveraged.title, 'Leveraged & inverse indexes');
    assert.equal(leveraged.warning, WARNING);
    assert.equal(factors.id, 'factors');
    assert.equal(factors.title, 'Factor ETFs');
    assert.equal(factors.warning, null);

    const seen = new Set();
    for (const [symbol, label] of Object.entries(REQUIRED_LEVERAGED)) {
      const item = leveraged.items.find((entry) => entry.symbol === symbol);
      assert.ok(item, `missing leveraged item ${symbol}`);
      assert.equal(item.label, label);
      assert.ok(typeof item.description === 'string' && item.description.length > 10);
      assert.equal(normalizeSymbol(symbol), symbol);
      assert.equal(seen.has(symbol), false);
      seen.add(symbol);
    }
    for (const [symbol, label] of Object.entries(REQUIRED_FACTORS)) {
      const item = factors.items.find((entry) => entry.symbol === symbol);
      assert.ok(item, `missing factor item ${symbol}`);
      assert.equal(item.label, label);
      assert.ok(typeof item.description === 'string' && item.description.length > 10);
      assert.equal(normalizeSymbol(symbol), symbol);
      assert.equal(seen.has(symbol), false);
      seen.add(symbol);
    }
    assert.equal(leveraged.items.length, 10);
    assert.equal(factors.items.length, 7);
    assert.equal(seen.size, 17);
    assert.equal(discovery.findDiscoveryItem('tqqq').label, 'Nasdaq 100 3x');
    assert.equal(discovery.findDiscoveryItem('NOPE'), null);

    // The offline search directory gets the same funds with their plain labels.
    const directory = discovery.discoveryDirectoryEntries();
    assert.equal(directory.length, 17);
    const tqqq = directory.find((entry) => entry.symbol === 'TQQQ');
    assert.match(tqqq.name, /Nasdaq 100 3x/);
  });

  await t.test('CNBC fallback keeps a quote when the chart feed has no 5D bars, and falls back to the 1D feed', async () => {
    const hits = [];
    const day1 = Date.UTC(2026, 11, 18, 15, 0, 0) / 1000; // Fri 10:00 New York time
    const day2 = Date.UTC(2026, 11, 21, 15, 0, 0) / 1000; // Mon 10:00 New York time
    const bar = (t, close) => ({
      close: String(close),
      high: String(close + 0.2),
      low: String(close - 0.2),
      open: String(close),
      tradeTimeinMills: String(t * 1000),
      volume: '1000',
    });
    const sqqqRow = {
      symbol: 'SQQQ',
      name: 'ProShares UltraPro Short QQQ',
      last: '39.23',
      change: '-0.55',
      change_pct: '-1.38',
      open: '0.00',
      high: '0.00',
      low: '0.00',
      volume: '32,208,069',
      yrhiprice: '90.72',
      yrloprice: '31.42',
      last_time: '2026-12-21',
      type: 'STOCK',
      subType: 'Exchange Traded Fund',
      exchange: 'NASDAQ',
      currencyCode: 'USD',
    };

    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      hits.push(url.href);
      if (url.hostname === 'quote.cnbc.com') {
        return jsonResponse({ FormattedQuoteResult: { FormattedQuote: [sqqqRow] } });
      }
      if (url.hostname === 'ts-api.cnbc.com' && url.pathname.endsWith('/5D.json')) {
        return jsonResponse({ status: 'ERROR', statusMessage: 'Error in getting bars for symbol: SQQQ' });
      }
      if (url.hostname === 'ts-api.cnbc.com' && url.pathname.endsWith('/1D.json')) {
        return jsonResponse({
          barData: {
            priceBars: [bar(day1, 38.5), bar(day1 + 300, 38.7), bar(day2, 38.9), bar(day2 + 300, 39.2)],
          },
        });
      }
      throw new Error(`Unexpected external request in CNBC fallback test: ${url.href}`);
    };

    try {
      const series = await getCnbcSeries('SQQQ', '1d');
      assert.deepEqual(series.closes, [38.9, 39.2]);
      assert.ok(hits.some((url) => url.includes('/5D.json')), 'tries 5D first');
      assert.ok(hits.some((url) => url.includes('/1D.json')), 'falls back to the 1D feed');

      const quote = await getCnbcFallbackQuote('SQQQ');
      assert.equal(quote.symbol, 'SQQQ');
      assert.equal(quote.name, 'ProShares UltraPro Short QQQ');
      assert.equal(quote.price, 39.23);
      closeTo(quote.previousClose, 39.78, 1e-9, 'previousClose');
      assert.equal(quote.instrumentType, 'ETF');
      assert.equal(quote.source, 'CNBC');
      assert.equal(quote.currency, 'USD');
      assert.deepEqual(quote.sparkline, [38.9, 39.23]);

      // Even with no chart bars at all in either feed, the price quote still works.
      globalThis.fetch = async (input) => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        if (url.hostname === 'quote.cnbc.com') {
          return jsonResponse({
            FormattedQuoteResult: {
              FormattedQuote: [
                {
                  ...sqqqRow,
                  symbol: 'SPXU',
                  name: 'ProShares UltraPro Short S&P500',
                  last: '37.67',
                  change: '-0.4',
                  change_pct: '-1.05',
                },
              ],
            },
          });
        }
        if (url.hostname === 'ts-api.cnbc.com') {
          return jsonResponse({ status: 'ERROR', statusMessage: 'Error in getting bars for symbol: SPXU' });
        }
        throw new Error(`Unexpected external request in CNBC fallback test: ${url.href}`);
      };
      const noSpark = await getCnbcFallbackQuote('SPXU');
      assert.equal(noSpark.symbol, 'SPXU');
      assert.equal(noSpark.price, 37.67);
      assert.equal(noSpark.instrumentType, 'ETF');
      assert.deepEqual(noSpark.sparkline, [37.67]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await t.test('discovery API, watchlist adds, search fallback, alerts and portfolio work for these funds', async () => {
    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      const yahooHost = url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com';
      if (yahooHost && /^\/v8\/finance\/chart\/[^/]+$/.test(url.pathname)) {
        const symbol = decodeURIComponent(url.pathname.match(/^\/v8\/finance\/chart\/([^/]+)$/)[1]).toUpperCase();
        const preset = FIXTURE_PRICES[symbol] || { price: 100, prev: 99 };
        const doc = structuredClone(chart1d);
        const meta = doc.chart.result[0].meta;
        meta.symbol = symbol;
        meta.regularMarketPrice = preset.price;
        meta.chartPreviousClose = preset.prev;
        meta.previousClose = preset.prev;
        meta.longName = `${symbol} Test Fund`;
        meta.shortName = `${symbol} Test Fund`;
        meta.instrumentType = 'ETF';
        meta.currency = 'USD';
        return jsonResponse(doc);
      }
      if (yahooHost && url.pathname === '/v1/finance/search') {
        // Search is unavailable; the app must fall back to its built-in directory.
        return jsonResponse({ error: 'search unavailable' }, 500);
      }
      throw new Error(`Unexpected external request in discovery test: ${url.href}`);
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
              resolve({ status: res.statusCode, headers: res.headers, setCookies: res.headers['set-cookie'] || [], data });
            });
          }
        );
        req.on('error', reject);
        if (payload !== null) req.write(payload);
        req.end();
      });
    }

    t.after(async () => {
      for (let i = 0; i < 100 && getAlertCheckMeta().running; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      globalThis.fetch = originalFetch;
      server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    // Without a session the browse list is not available.
    const anonymous = await request('GET', '/api/discovery');
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.data.error, 'Sign in to continue.');

    const registered = await request('POST', '/api/auth/register', {
      body: { email: 'browse-tester@example.com', password: 'Browse-tester-123' },
    });
    assert.equal(registered.status, 201);
    const cookie = parseCookie(registered.setCookies);
    assert.ok(cookie);

    // Signed-in users get both groups with labels and the leverage warning.
    const catalogRes = await request('GET', '/api/discovery', { cookie });
    assert.equal(catalogRes.status, 200);
    assert.equal(catalogRes.data.leveragedWarning, WARNING);
    assert.equal(catalogRes.data.groups.length, 2);
    const allItems = catalogRes.data.groups.flatMap((group) => group.items);
    assert.equal(allItems.length, 17);
    assert.equal(allItems.find((item) => item.symbol === 'TQQQ').label, 'Nasdaq 100 3x');
    assert.equal(allItems.find((item) => item.symbol === 'MTUM').label, 'Momentum');
    for (const item of allItems) {
      assert.equal(normalizeSymbol(item.symbol), item.symbol);
      assert.ok(item.label.length > 2);
      assert.ok(item.description.length > 10);
    }

    // Add leveraged and factor funds to a watchlist without typing symbols in search.
    const lists = await request('GET', '/api/watchlists', { cookie });
    const listId = lists.data.watchlists[0].id;
    const picks = ['TQQQ', 'SQQQ', 'MTUM', 'SCHD'];
    for (const symbol of picks) {
      const added = await request('POST', `/api/watchlists/${encodeURIComponent(listId)}/symbols`, {
        cookie,
        body: { symbol },
      });
      assert.equal(added.status, 200, `add ${symbol}`);
      assert.equal(added.data.added, true);
      assert.ok(added.data.quote, `quote for ${symbol}`);
      assert.ok(added.data.quote.price > 0);
      assert.equal(added.data.quote.symbol, symbol);
    }

    const watchlist = await request('GET', `/api/watchlist?watchlistId=${encodeURIComponent(listId)}`, { cookie });
    assert.equal(watchlist.status, 200);
    for (const symbol of picks) {
      assert.ok(watchlist.data.symbols.includes(symbol));
      const quote = watchlist.data.quotes.find((item) => item.symbol === symbol);
      assert.ok(quote, `watchlist quote for ${symbol}`);
      assert.equal(quote.price, FIXTURE_PRICES[symbol].price);
    }
    assert.equal(watchlist.data.failed.length, 0);

    // Alerts accept these tickers like any other symbol.
    const alertRes = await request('POST', '/api/alerts', {
      cookie,
      body: { symbol: 'TQQQ', type: 'price_above', value: 9999 },
    });
    assert.equal(alertRes.status, 201);
    assert.equal(alertRes.data.alert.symbol, 'TQQQ');
    const alertsRes = await request('GET', '/api/alerts', { cookie });
    assert.ok(alertsRes.data.alerts.some((alert) => alert.symbol === 'TQQQ'));

    // The portfolio values a leveraged fund with the live quote.
    const holding = await request('POST', '/api/portfolio', {
      cookie,
      body: { symbol: 'TQQQ', quantity: 2, buyPrice: 50, buyDate: '2026-12-01' },
    });
    assert.equal(holding.status, 201);
    assert.equal(holding.data.holding.symbol, 'TQQQ');
    const overview = await request('GET', '/api/portfolio/overview', { cookie });
    assert.equal(overview.status, 200);
    assert.equal(overview.data.holdings.length, 1);
    assert.equal(overview.data.holdings[0].symbol, 'TQQQ');
    assert.equal(overview.data.holdings[0].priceAvailable, true);
    assert.equal(overview.data.holdings[0].price, 54.19);
    closeTo(overview.data.holdings[0].currentValue, 108.38);
    closeTo(overview.data.holdings[0].profitLoss, 8.38);
    assert.equal(overview.data.summary.pricedCount, 1);

    // Text search still finds the funds when Yahoo search is down.
    const byLabel = await request('GET', '/api/search?q=nasdaq%20100%203x', { cookie });
    assert.equal(byLabel.status, 200);
    assert.equal(byLabel.data.results[0].symbol, 'TQQQ');
    assert.equal(byLabel.data.results[0].typeLabel, 'ETF');

    const byTicker = await request('GET', '/api/search?q=TQQQ', { cookie });
    assert.equal(byTicker.data.results[0].symbol, 'TQQQ');

    const byTheme = await request('GET', '/api/search?q=momentum', { cookie });
    assert.ok(byTheme.data.results.some((item) => item.symbol === 'MTUM'));

    const byDividend = await request('GET', '/api/search?q=dividend', { cookie });
    assert.ok(byDividend.data.results.some((item) => item.symbol === 'SCHD'));
  });
});
