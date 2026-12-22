import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-charts-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const { app } = await import('../server/index.js');
const originalFetch = globalThis.fetch;

let handler = async (url) => {
  throw new Error(`Unexpected external request in charts test: ${url.href}`);
};
globalThis.fetch = async (input, init) => handler(new URL(typeof input === 'string' ? input : input.url), init);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function closeTo(actual, expected, epsilon = 1e-6, label = '') {
  assert.equal(typeof actual, 'number', `${label} should be a number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: expected ${expected}, got ${actual}`);
}

function yahooChart({ symbol, interval, count, price, previousClose, name = 'Chart Test Corp' }) {
  const step = { '5m': 300, '15m': 900, '30m': 1800, '60m': 3600, '1d': 86400 }[interval] || 86400;
  const start = 1797000000;
  const timestamp = [];
  const open = [];
  const high = [];
  const low = [];
  const close = [];
  const volume = [];
  for (let i = 0; i < count; i += 1) {
    timestamp.push(start + i * step);
    const o = 100 + i;
    open.push(o);
    high.push(o + 2);
    low.push(o - 2);
    close.push(o + 1);
    volume.push(1000 + i * 100);
  }
  const lastClose = close[close.length - 1];
  return {
    chart: {
      result: [
        {
          meta: {
            symbol,
            longName: name,
            shortName: name,
            currency: 'USD',
            exchangeTimezoneName: 'America/New_York',
            regularMarketPrice: price ?? lastClose,
            chartPreviousClose: previousClose ?? 95,
            previousClose: previousClose ?? 95,
          },
          timestamp,
          indicators: { quote: [{ open, high, low, close, volume }] },
        },
      ],
      error: null,
    },
  };
}

function cnbcChart(bars) {
  return {
    barData: {
      priceBars: bars.map((bar) => ({
        tradeTime: String(bar.t),
        tradeTimeinMills: String(bar.t * 1000),
        open: bar.o.toFixed(4),
        high: bar.h.toFixed(4),
        low: bar.l.toFixed(4),
        close: bar.c.toFixed(4),
        volume: bar.v,
      })),
    },
  };
}

function sessionBars(day, count = 6) {
  const base = Date.UTC(2026, 11, day, 14, 30) / 1000;
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const o = 10 + i * 0.1;
    bars.push({ t: base + i * 300, o, h: o + 0.5, l: o - 0.5, c: o + 0.2, v: 100 + i });
  }
  return bars;
}

function dailyBars(count, startPrice = 30) {
  const base = Date.UTC(2026, 11, 18) / 1000;
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const o = startPrice + i;
    bars.push({ t: base + i * 86400, o, h: o + 1, l: o - 1, c: o + 0.5, v: 5000 + i * 10 });
  }
  return bars;
}

test('Charts data and direct stock access', async (t) => {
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
            resolve({ status: res.statusCode, setCookies: res.headers['set-cookie'] || [], data, text });
          });
        }
      );
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  async function register(email) {
    const res = await request('POST', '/api/auth/register', { body: { email, password: 'Charts-test-123' } });
    assert.equal(res.status, 201, `register ${email}: ${res.text}`);
    const raw = res.setCookies.find((item) => item.startsWith('mp_session='));
    return raw.split(';')[0];
  }

  try {
    await t.test('candles endpoint returns OHLCV for every timeframe and rejects bad input', async () => {
      const seen = [];
      handler = async (url) => {
        if (url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com') {
          const match = url.pathname.match(/^\/v8\/finance\/chart\/([^/]+)$/);
          if (match) {
            const symbol = decodeURIComponent(match[1]);
            const range = url.searchParams.get('range');
            const interval = url.searchParams.get('interval');
            seen.push({ symbol, range, interval });
            const counts = { '5m': 6, '15m': 4, '30m': 3, '60m': 2, '1d': 3 };
            return jsonResponse(
              yahooChart({ symbol, interval, count: counts[interval] || 3, price: 111, previousClose: 95 })
            );
          }
        }
        throw new Error(`Unexpected external request: ${url.href}`);
      };

      const cookie = await register('charts-yahoo@example.com');
      const anonymous = await request('GET', '/api/stocks/CHARTY/candles?timeframe=1d');
      assert.equal(anonymous.status, 401);

      const expected = {
        '1d': { interval: '5m', intraday: true, count: 6, range: '1d' },
        '1w': { interval: '30m', intraday: true, count: 3, range: '5d' },
        '1m': { interval: '1d', intraday: false, count: 3, range: '1mo' },
        '5m': { interval: '5m', intraday: true, count: 6, range: '5d' },
        '15m': { interval: '15m', intraday: true, count: 4, range: '5d' },
        '1h': { interval: '60m', intraday: true, count: 2, range: '1mo' },
      };

      for (const [timeframe, info] of Object.entries(expected)) {
        const res = await request('GET', `/api/stocks/CHARTY/candles?timeframe=${timeframe}`, { cookie });
        assert.equal(res.status, 200, `timeframe ${timeframe}: ${res.text}`);
        assert.equal(res.data.symbol, 'CHARTY');
        assert.equal(res.data.name, 'Chart Test Corp');
        assert.equal(res.data.timeframe, timeframe);
        assert.equal(res.data.interval, info.interval, `interval for ${timeframe}`);
        assert.equal(res.data.intraday, info.intraday, `intraday for ${timeframe}`);
        assert.equal(res.data.source, 'Yahoo Finance');
        assert.equal(res.data.currency, 'USD');
        assert.equal(res.data.note, null);
        assert.equal(res.data.previousClose, 95);
        assert.equal(res.data.last, 111);
        assert.equal(res.data.candles.length, info.count, `candles for ${timeframe}`);
        assert.deepEqual(res.data.candles[0], {
          t: 1797000000,
          o: 100,
          h: 102,
          l: 98,
          c: 101,
          v: 1000,
        });
        const lastCandle = res.data.candles[res.data.candles.length - 1];
        closeTo(lastCandle.c, 100 + info.count, 1e-9, `last close for ${timeframe}`);
        assert.ok(lastCandle.h >= lastCandle.c && lastCandle.l <= lastCandle.c);
        assert.ok(
          seen.some((item) => item.symbol === 'CHARTY' && item.range === info.range && item.interval === info.interval),
          `Yahoo was asked for range ${info.range} with interval ${info.interval}`
        );
      }

      const badTimeframe = await request('GET', '/api/stocks/CHARTY/candles?timeframe=2h', { cookie });
      assert.equal(badTimeframe.status, 400);
      assert.match(badTimeframe.data.error, /Unsupported chart timeframe/i);
      const badSymbol = await request('GET', '/api/stocks/!!!%/candles?timeframe=1d', { cookie });
      assert.ok([400, 404].includes(badSymbol.status));
    });

    await t.test('CNBC fallback builds intraday candles and falls back to daily candles with a note', async () => {
      handler = async (url) => {
        if (url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com') {
          if (url.pathname.startsWith('/v8/finance/chart/')) {
            return jsonResponse({ chart: { result: null, error: { description: 'No chart data' } } });
          }
        }
        if (url.hostname === 'ts-api.cnbc.com' && url.pathname.startsWith('/harmony/app/charts/')) {
          const tf = url.pathname.match(/\/harmony\/app\/charts\/([^/.]+)\.json/)?.[1];
          const symbol = url.searchParams.get('symbol');
          if (symbol === 'CBFIVE') {
            if (tf === '5D') return jsonResponse(cnbcChart([...sessionBars(21), ...sessionBars(22)]));
            if (tf === '1M') return jsonResponse(cnbcChart(dailyBars(2)));
            return jsonResponse({ error: 'no bars' }, 404);
          }
          if (symbol === 'CBDAILY') {
            if (tf === '1M') return jsonResponse(cnbcChart(dailyBars(3)));
            return jsonResponse({ error: 'no intraday bars' }, 404);
          }
        }
        if (url.hostname === 'quote.cnbc.com') {
          const symbols = (url.searchParams.get('symbols') || '').split('|').filter(Boolean);
          const list = [];
          for (const symbol of symbols) {
            if (symbol === 'CBFIVE' || symbol === 'CBDAILY') {
              list.push({
                symbol,
                last: '20.50',
                change: '0.50',
                name: symbol === 'CBFIVE' ? 'Fallback Five Corp' : 'Daily Only Corp',
                currencyCode: 'USD',
              });
            }
          }
          return jsonResponse({ FormattedQuoteResult: { FormattedQuote: list } });
        }
        throw new Error(`Unexpected external request: ${url.href}`);
      };

      const cookie = await register('charts-cnbc@example.com');

      const fifteen = await request('GET', '/api/stocks/CBFIVE/candles?timeframe=15m', { cookie });
      assert.equal(fifteen.status, 200, fifteen.text);
      assert.equal(fifteen.data.source, 'CNBC');
      assert.equal(fifteen.data.name, 'Fallback Five Corp');
      assert.equal(fifteen.data.timeframe, '15m');
      assert.equal(fifteen.data.interval, '15m');
      assert.equal(fifteen.data.intraday, true);
      assert.equal(fifteen.data.last, 20.5);
      assert.equal(fifteen.data.previousClose, 20);
      assert.equal(fifteen.data.candles.length, 4);
      const firstBucket = fifteen.data.candles[0];
      assert.equal(firstBucket.t, Date.UTC(2026, 11, 21, 14, 30) / 1000);
      closeTo(firstBucket.o, 10, 1e-9, 'bucket open');
      closeTo(firstBucket.h, 10.7, 1e-9, 'bucket high');
      closeTo(firstBucket.l, 9.5, 1e-9, 'bucket low');
      closeTo(firstBucket.c, 10.4, 1e-9, 'bucket close');
      assert.equal(firstBucket.v, 303);

      const intraday = await request('GET', '/api/stocks/CBFIVE/candles?timeframe=1d', { cookie });
      assert.equal(intraday.status, 200, intraday.text);
      assert.equal(intraday.data.interval, '5m');
      assert.equal(intraday.data.intraday, true);
      assert.equal(intraday.data.candles.length, 6);
      assert.match(intraday.data.note || '', /5-minute candles/i);

      const hourly = await request('GET', '/api/stocks/CBFIVE/candles?timeframe=1h', { cookie });
      assert.equal(hourly.status, 200, hourly.text);
      assert.equal(hourly.data.interval, '1h');
      assert.equal(hourly.data.intraday, true);
      assert.equal(hourly.data.candles.length, 2);

      const daily = await request('GET', '/api/stocks/CBFIVE/candles?timeframe=1m', { cookie });
      assert.equal(daily.status, 200, daily.text);
      assert.equal(daily.data.interval, '1d');
      assert.equal(daily.data.intraday, false);
      assert.equal(daily.data.note, null);
      assert.equal(daily.data.candles.length, 2);

      const dailyFallback = await request('GET', '/api/stocks/CBDAILY/candles?timeframe=15m', { cookie });
      assert.equal(dailyFallback.status, 200, dailyFallback.text);
      assert.equal(dailyFallback.data.source, 'CNBC');
      assert.equal(dailyFallback.data.timeframe, '15m');
      assert.equal(dailyFallback.data.interval, '1d');
      assert.equal(dailyFallback.data.intraday, false);
      assert.match(dailyFallback.data.note || '', /daily candles instead/i);
      assert.equal(dailyFallback.data.candles.length, 3);
      assert.equal(dailyFallback.data.name, 'Daily Only Corp');
    });

    await t.test('viewing a stock, chart or search result never adds it to the watchlist', async () => {
      handler = async (url) => {
        if (url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com') {
          if (url.pathname === '/v1/finance/search') {
            return jsonResponse({
              quotes: [{ symbol: 'FREV', longname: 'Free View Corp', exchDisp: 'NASDAQ', quoteType: 'EQUITY' }],
            });
          }
          if (url.pathname.startsWith('/v8/finance/chart/FREV')) {
            const interval = url.searchParams.get('interval') || '1d';
            const range = url.searchParams.get('range') || '1d';
            const count = range === '1y' ? 30 : interval === '5m' ? 8 : 5;
            return jsonResponse(
              yahooChart({ symbol: 'FREV', interval, count, price: 111, previousClose: 100, name: 'Free View Corp' })
            );
          }
          if (url.pathname.startsWith('/ws/fundamentals-timeseries/')) {
            return jsonResponse({
              timeseries: {
                result: [
                  {
                    meta: { type: ['annualOrdinarySharesNumber'] },
                    annualOrdinarySharesNumber: [{ reportedValue: { raw: 5000000 }, asOfDate: '2025-12-31' }],
                  },
                ],
              },
            });
          }
        }
        throw new Error(`Unexpected external request: ${url.href}`);
      };

      const cookie = await register('charts-direct@example.com');
      const listsBefore = await request('GET', '/api/watchlists', { cookie });
      assert.equal(listsBefore.status, 200);
      const listId = listsBefore.data.watchlists[0].id;
      const symbolsBefore = [...listsBefore.data.watchlists[0].symbols];
      assert.equal(symbolsBefore.includes('FREV'), false);

      const search = await request('GET', '/api/search?q=FREV', { cookie });
      assert.equal(search.status, 200, search.text);
      assert.ok(search.data.results.some((item) => item.symbol === 'FREV'));

      const overview = await request('GET', '/api/stocks/FREV/overview', { cookie });
      assert.equal(overview.status, 200, overview.text);
      assert.equal(overview.data.symbol, 'FREV');
      assert.equal(overview.data.inWatchlist, false);
      assert.equal(overview.data.price, 111);

      const candles = await request('GET', '/api/stocks/FREV/candles?timeframe=1d', { cookie });
      assert.equal(candles.status, 200, candles.text);
      assert.equal(candles.data.symbol, 'FREV');
      assert.ok(candles.data.candles.length > 0);

      const listsAfter = await request('GET', '/api/watchlists', { cookie });
      assert.equal(listsAfter.data.watchlists.length, listsBefore.data.watchlists.length);
      const listAfter = listsAfter.data.watchlists.find((list) => list.id === listId);
      assert.deepEqual(listAfter.symbols, symbolsBefore);
      assert.equal(listAfter.symbols.includes('FREV'), false);

      const selectedAfter = await request('GET', `/api/watchlist?watchlistId=${encodeURIComponent(listId)}`, {
        cookie,
      });
      assert.equal(selectedAfter.status, 200);
      assert.equal(selectedAfter.data.symbols.includes('FREV'), false);
    });
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
