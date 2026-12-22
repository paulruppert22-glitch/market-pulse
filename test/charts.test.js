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

function yahooChart({ symbol, interval, count, price, previousClose, name = 'Chart Test Corp', start = 1797000000 }) {
  const step = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '60m': 3600, '1d': 86400 }[interval] || 86400;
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

function minuteBars(day, count = 6) {
  const base = Date.UTC(2026, 11, day, 14, 30) / 1000;
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const o = 10 + i * 0.1;
    bars.push({ t: base + i * 60, o, h: o + 0.5, l: o - 0.5, c: o + 0.2, v: 50 + i });
  }
  return bars;
}

function fiveMinuteBars(count = 12, start = Date.UTC(2026, 11, 21, 14, 0) / 1000) {
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const o = 20 + i * 0.25;
    bars.push({ t: start + i * 300, o, h: o + 0.8, l: o - 0.4, c: o + 0.5, v: 500 + i * 10 });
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
        '1d': { interval: '5m', intraday: true, count: 6, range: '1d', lastClose: 106, resampled: false },
        '1w': { interval: '30m', intraday: true, count: 3, range: '5d', lastClose: 103, resampled: false },
        '1m': { interval: '1d', intraday: false, count: 3, range: '1mo', lastClose: 103, resampled: false },
        '5m': { interval: '5m', intraday: true, count: 6, range: '5d', lastClose: 106, resampled: false },
        '15m': { interval: '15m', intraday: true, count: 4, range: '5d', lastClose: 104, resampled: false },
        '1h': { interval: '60m', intraday: true, count: 2, range: '1mo', lastClose: 102, resampled: false },
        '1min': { interval: '1m', intraday: true, count: 3, range: '1d', lastClose: 103, resampled: false },
        '10s': {
          interval: '10s',
          yahooInterval: '1m',
          intraday: true,
          count: 18,
          range: '1d',
          lastClose: 103,
          resampled: true,
          baseInterval: '1m',
        },
      };

      for (const [timeframe, info] of Object.entries(expected)) {
        const res = await request('GET', `/api/stocks/CHARTY/candles?timeframe=${timeframe}`, { cookie });
        assert.equal(res.status, 200, `timeframe ${timeframe}: ${res.text}`);
        assert.equal(res.data.symbol, 'CHARTY');
        assert.equal(res.data.name, 'Chart Test Corp');
        assert.equal(res.data.timeframe, timeframe);
        assert.equal(res.data.interval, info.interval, `interval for ${timeframe}`);
        assert.equal(res.data.intraday, info.intraday, `intraday for ${timeframe}`);
        assert.equal(res.data.resampled, info.resampled, `resampled for ${timeframe}`);
        assert.equal(res.data.baseInterval, info.baseInterval ?? null, `baseInterval for ${timeframe}`);
        assert.equal(res.data.source, 'Yahoo Finance');
        assert.equal(res.data.currency, 'USD');
        if (info.resampled) {
          assert.match(res.data.note || '', /built from 1-minute bars/i);
          assert.match(res.data.note || '', /not native 10-second data/i);
        } else {
          assert.equal(res.data.note, null);
        }
        assert.equal(res.data.previousClose, 95);
        assert.equal(res.data.last, 111);
        assert.equal(res.data.candles.length, info.count, `candles for ${timeframe}`);
        if (info.resampled) {
          const first = res.data.candles[0];
          assert.equal(first.t, 1797000000);
          closeTo(first.o, 100, 1e-9, 'first 10s open');
          closeTo(first.h, 100 + 1 / 6, 1e-6, 'first 10s high');
          closeTo(first.l, 98, 1e-9, 'first 10s low');
          closeTo(first.c, 100 + 1 / 6, 1e-6, 'first 10s close');
          closeTo(first.v, 1000 / 6, 1e-6, 'first 10s volume');
        } else {
          assert.deepEqual(res.data.candles[0], {
            t: 1797000000,
            o: 100,
            h: 102,
            l: 98,
            c: 101,
            v: 1000,
          });
        }
        const lastCandle = res.data.candles[res.data.candles.length - 1];
        closeTo(lastCandle.c, info.lastClose, 1e-9, `last close for ${timeframe}`);
        if (info.resampled) {
          assert.equal(lastCandle.t, 1797000000 + 2 * 60 + 50, 'last 10s bucket of the last 1-minute bar');
        }
        assert.ok(lastCandle.h >= lastCandle.c && lastCandle.l <= lastCandle.c);
        const yahooInterval = info.yahooInterval || info.interval;
        assert.ok(
          seen.some((item) => item.symbol === 'CHARTY' && item.range === info.range && item.interval === yahooInterval),
          `Yahoo was asked for range ${info.range} with interval ${yahooInterval}`
        );
      }

      const badTimeframe = await request('GET', '/api/stocks/CHARTY/candles?timeframe=2h', { cookie });
      assert.equal(badTimeframe.status, 400);
      assert.match(badTimeframe.data.error, /Unsupported chart timeframe/i);
      const badSymbol = await request('GET', '/api/stocks/!!!%/candles?timeframe=1d', { cookie });
      assert.ok([400, 404].includes(badSymbol.status));
    });

    await t.test('candle series are capped at 300 and the latest-candle refresh returns one candle', async () => {
      handler = async (url) => {
        if (url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com') {
          const match = url.pathname.match(/^\/v8\/finance\/chart\/([^/]+)$/);
          if (match) {
            const symbol = decodeURIComponent(match[1]);
            const interval = url.searchParams.get('interval') || '1d';
            const count = interval === '1m' || interval === '5m' ? 420 : 5;
            return jsonResponse(
              yahooChart({ symbol, interval, count, previousClose: 99, name: 'Cap Test Corp', start: 1797000000 })
            );
          }
        }
        throw new Error(`Unexpected external request: ${url.href}`);
      };

      const cookie = await register('charts-cap@example.com');
      const start = 1797000000;

      // 10s: the newest 300 buckets come from the last 50 one-minute bars (bars 370..419).
      const ten = await request('GET', '/api/stocks/CAPY/candles?timeframe=10s', { cookie });
      assert.equal(ten.status, 200, ten.text);
      assert.equal(ten.data.interval, '10s');
      assert.equal(ten.data.resampled, true);
      assert.equal(ten.data.baseInterval, '1m');
      assert.match(ten.data.note || '', /built from 1-minute bars/i);
      assert.equal(ten.data.candles.length, 300);
      assert.equal(ten.data.candles[0].t, start + 370 * 60);
      assert.equal(ten.data.candles[0].o, 100 + 370);
      assert.equal(ten.data.candles[299].t, start + 419 * 60 + 50);
      closeTo(ten.data.candles[299].c, 100 + 419 + 1, 1e-9, 'last 10s close');
      closeTo(ten.data.candles[0].v, (1000 + 370 * 100) / 6, 1e-3, 'first 10s volume');
      for (let i = 1; i < ten.data.candles.length; i += 1) {
        assert.equal(ten.data.candles[i].t - ten.data.candles[i - 1].t, 10, '10-second spacing');
      }

      // 1min: the newest 300 one-minute bars (bars 120..419).
      const one = await request('GET', '/api/stocks/CAPY/candles?timeframe=1min', { cookie });
      assert.equal(one.status, 200, one.text);
      assert.equal(one.data.interval, '1m');
      assert.equal(one.data.intraday, true);
      assert.equal(one.data.resampled, false);
      assert.equal(one.data.baseInterval, null);
      assert.equal(one.data.note, null);
      assert.equal(one.data.candles.length, 300);
      assert.equal(one.data.candles[0].t, start + 120 * 60);
      assert.equal(one.data.candles[0].o, 100 + 120);
      assert.equal(one.data.candles[299].t, start + 419 * 60);
      closeTo(one.data.candles[299].c, 100 + 419 + 1, 1e-9, 'last 1min close');

      // 5m: previously up to 400 candles; now also capped at the newest 300 (bars 120..419).
      const five = await request('GET', '/api/stocks/CAPY/candles?timeframe=5m', { cookie });
      assert.equal(five.status, 200, five.text);
      assert.equal(five.data.interval, '5m');
      assert.equal(five.data.resampled, false);
      assert.equal(five.data.candles.length, 300);
      assert.equal(five.data.candles[0].t, start + 120 * 300);
      assert.equal(five.data.candles[0].o, 100 + 120);
      assert.equal(five.data.candles[299].t, start + 419 * 300);

      // Latest candle: one candle only, never the whole series.
      const latest = await request('GET', '/api/stocks/CAPY/candles/latest?timeframe=10s', { cookie });
      assert.equal(latest.status, 200, latest.text);
      assert.equal(latest.data.candles, undefined, 'latest response does not resend the full series');
      assert.equal(latest.data.symbol, 'CAPY');
      assert.equal(latest.data.timeframe, '10s');
      assert.equal(latest.data.interval, '10s');
      assert.equal(latest.data.bucketSeconds, 10);
      assert.equal(latest.data.active, false, 'a quote without market hours does not append candles');
      assert.equal(latest.data.appended, false);
      assert.ok(latest.data.candle);
      assert.equal(latest.data.candle.t, ten.data.candles[299].t);
      closeTo(latest.data.candle.c, ten.data.candles[299].c, 1e-9, 'latest candle close');
      assert.equal(typeof latest.data.last, 'number');
      assert.equal(typeof latest.data.updatedAt, 'number');

      const latestBad = await request('GET', '/api/stocks/CAPY/candles/latest?timeframe=5m', { cookie });
      assert.equal(latestBad.status, 400);
      assert.match(latestBad.data.error, /10s and 1min/i);
      const latestAnon = await request('GET', '/api/stocks/CAPY/candles/latest?timeframe=10s');
      assert.equal(latestAnon.status, 401);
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
            if (tf === '1D') return jsonResponse(cnbcChart([...minuteBars(21), ...minuteBars(22)]));
            if (tf === '1M') return jsonResponse(cnbcChart(dailyBars(2)));
            return jsonResponse({ error: 'no bars' }, 404);
          }
          if (symbol === 'CBDAILY') {
            if (tf === '1M') return jsonResponse(cnbcChart(dailyBars(3)));
            return jsonResponse({ error: 'no intraday bars' }, 404);
          }
          if (symbol === 'CBCOIN=') {
            // Like BTC-USD on CNBC: no 1D feed, only 5D five-minute bars.
            if (tf === '5D') return jsonResponse(cnbcChart(fiveMinuteBars(12)));
            return jsonResponse({ error: 'no 1D bars' }, 404);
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
            } else if (symbol === 'CBCOIN=') {
              list.push({ symbol, last: '22.75', change: '-0.25', name: 'Coin Test', currencyCode: 'USD' });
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

      // 1-minute candles straight from CNBC's 1D feed (two regular sessions, six bars each).
      const cnbcMinute = await request('GET', '/api/stocks/CBFIVE/candles?timeframe=1min', { cookie });
      assert.equal(cnbcMinute.status, 200, cnbcMinute.text);
      assert.equal(cnbcMinute.data.source, 'CNBC');
      assert.equal(cnbcMinute.data.timeframe, '1min');
      assert.equal(cnbcMinute.data.interval, '1m');
      assert.equal(cnbcMinute.data.intraday, true);
      assert.equal(cnbcMinute.data.resampled, false);
      assert.equal(cnbcMinute.data.baseInterval, null);
      assert.equal(cnbcMinute.data.note, null);
      assert.equal(cnbcMinute.data.candles.length, 12);
      assert.equal(cnbcMinute.data.candles[0].t, Date.UTC(2026, 11, 21, 14, 30) / 1000);
      assert.equal(cnbcMinute.data.candles[0].o, 10);
      closeTo(cnbcMinute.data.candles[11].c, 10.7, 1e-9, 'last 1min close');

      // 10-second candles built from those 1-minute bars, with an honest note.
      const cnbcTen = await request('GET', '/api/stocks/CBFIVE/candles?timeframe=10s', { cookie });
      assert.equal(cnbcTen.status, 200, cnbcTen.text);
      assert.equal(cnbcTen.data.source, 'CNBC');
      assert.equal(cnbcTen.data.timeframe, '10s');
      assert.equal(cnbcTen.data.interval, '10s');
      assert.equal(cnbcTen.data.intraday, true);
      assert.equal(cnbcTen.data.resampled, true);
      assert.equal(cnbcTen.data.baseInterval, '1m');
      assert.match(cnbcTen.data.note || '', /10-second candles are built from 1-minute bars/i);
      assert.match(cnbcTen.data.note || '', /not native 10-second data/i);
      assert.equal(cnbcTen.data.candles.length, 72);
      const firstTen = cnbcTen.data.candles[0];
      assert.equal(firstTen.t, Date.UTC(2026, 11, 21, 14, 30) / 1000);
      closeTo(firstTen.o, 10, 1e-9, 'first CNBC 10s open');
      closeTo(firstTen.h, 10 + 0.2 / 6, 1e-6, 'first CNBC 10s high');
      closeTo(firstTen.l, 9.5, 1e-9, 'first CNBC 10s low');
      closeTo(firstTen.c, 10 + 0.2 / 6, 1e-6, 'first CNBC 10s close');
      closeTo(firstTen.v, 50 / 6, 1e-6, 'first CNBC 10s volume');
      const lastTen = cnbcTen.data.candles[71];
      assert.equal(lastTen.t, Date.UTC(2026, 11, 22, 14, 35) / 1000 + 50);
      closeTo(lastTen.c, 10.7, 1e-9, 'last CNBC 10s close');

      // No intraday bars at all: 10s falls back to daily candles with the daily note.
      const dailyTen = await request('GET', '/api/stocks/CBDAILY/candles?timeframe=10s', { cookie });
      assert.equal(dailyTen.status, 200, dailyTen.text);
      assert.equal(dailyTen.data.interval, '1d');
      assert.equal(dailyTen.data.intraday, false);
      assert.equal(dailyTen.data.resampled, false);
      assert.equal(dailyTen.data.baseInterval, null);
      assert.match(dailyTen.data.note || '', /daily candles instead/i);
      assert.equal(dailyTen.data.candles.length, 3);

      // Crypto symbol without a 1D feed: 10s is built from 5-minute bars and capped at 300.
      const coinStart = Date.UTC(2026, 11, 21, 14, 0) / 1000;
      const coinTen = await request('GET', '/api/stocks/CBCOIN-USD/candles?timeframe=10s', { cookie });
      assert.equal(coinTen.status, 200, coinTen.text);
      assert.equal(coinTen.data.source, 'CNBC');
      assert.equal(coinTen.data.interval, '10s');
      assert.equal(coinTen.data.intraday, true);
      assert.equal(coinTen.data.resampled, true);
      assert.equal(coinTen.data.baseInterval, '5m');
      assert.match(coinTen.data.note || '', /10-second candles are built from 5-minute bars/i);
      assert.equal(coinTen.data.candles.length, 300, 'crypto 10s series is capped at 300');
      assert.equal(coinTen.data.candles[0].t, coinStart + 2 * 300);
      assert.equal(coinTen.data.candles[299].t, coinStart + 11 * 300 + 290);
      closeTo(coinTen.data.candles[299].c, 20 + 11 * 0.25 + 0.5, 1e-9, 'last coin 10s close');
      assert.equal(coinTen.data.last, 22.75);
      assert.equal(coinTen.data.previousClose, 23);
      assert.equal(coinTen.data.name, 'Coin Test');

      // Crypto 1min built from the 5-minute bars is labelled as resampled too.
      const coinMinute = await request('GET', '/api/stocks/CBCOIN-USD/candles?timeframe=1min', { cookie });
      assert.equal(coinMinute.status, 200, coinMinute.text);
      assert.equal(coinMinute.data.interval, '1m');
      assert.equal(coinMinute.data.resampled, true);
      assert.equal(coinMinute.data.baseInterval, '5m');
      assert.match(coinMinute.data.note || '', /1-minute candles are built from 5-minute bars/i);
      assert.equal(coinMinute.data.candles.length, 60);
      assert.equal(coinMinute.data.candles[0].t, coinStart);
      assert.equal(coinMinute.data.candles[59].t, coinStart + 11 * 300 + 240);
      closeTo(coinMinute.data.candles[59].c, 20 + 11 * 0.25 + 0.5, 1e-9, 'last coin 1min close');

      // Latest candle endpoint over CNBC fallback data.
      const cnbcLatest = await request('GET', '/api/stocks/CBFIVE/candles/latest?timeframe=10s', { cookie });
      assert.equal(cnbcLatest.status, 200, cnbcLatest.text);
      assert.equal(cnbcLatest.data.candles, undefined);
      assert.equal(cnbcLatest.data.timeframe, '10s');
      assert.equal(cnbcLatest.data.bucketSeconds, 10);
      assert.ok(cnbcLatest.data.candle);
      for (const field of ['t', 'o', 'h', 'l', 'c', 'v']) {
        assert.equal(typeof cnbcLatest.data.candle[field], 'number', `latest candle ${field}`);
      }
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
