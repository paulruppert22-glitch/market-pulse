import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'yahoo');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-yahoo-fixtures-'));
process.env.DATA_DIR = dataDir;
delete process.env.MARKET_PULSE_DATA_DIR;

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8'));
}

const CHART_FIXTURES = {
  'AAPL:1d:5m': loadFixture('chart-aapl-1d.json'),
  'AAPL:5d:30m': loadFixture('chart-aapl-5d.json'),
  'AAPL:1mo:1d': loadFixture('chart-aapl-1mo.json'),
  'AAPL:6mo:1d': loadFixture('chart-aapl-6mo.json'),
  'AAPL:1y:1d': loadFixture('chart-aapl-1y.json'),
  'MSFT:1d:5m': loadFixture('chart-msft-1d.json'),
  'SPY:1d:5m': loadFixture('chart-spy-1d.json'),
};
const FUNDAMENTALS_FIXTURE = loadFixture('fundamentals-aapl.json');
const SEARCH_FIXTURE = loadFixture('search-apple.json');

const originalFetch = globalThis.fetch;
const requests = [];
let mode = 'fixtures';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Serves only Yahoo Finance hosts. Any CNBC or other fallback request fails the test by throwing.
async function fixtureFetch(input) {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const entry = {
    host: url.hostname,
    pathname: url.pathname,
    params: Object.fromEntries(url.searchParams),
  };
  requests.push(entry);

  if (entry.host !== 'query1.finance.yahoo.com' && entry.host !== 'query2.finance.yahoo.com') {
    throw new Error(`Unexpected non-Yahoo request (a fallback was called): ${url.href}`);
  }
  if (mode === 'rate-limit') {
    return jsonResponse({ finance: { error: { code: 'Too Many Requests', description: 'Too Many Requests' } } }, 429);
  }

  // Simulate a primary-host outage for SPY so the code must fail over to the second Yahoo host.
  if (entry.host === 'query1.finance.yahoo.com' && url.pathname === '/v8/finance/chart/SPY') {
    return jsonResponse(
      { chart: { result: null, error: { code: 'Internal Server Error', description: 'fixture primary outage' } } },
      500
    );
  }

  const chartMatch = url.pathname.match(/^\/v8\/finance\/chart\/([^/]+)$/);
  if (chartMatch) {
    const symbol = decodeURIComponent(chartMatch[1]).toUpperCase();
    if (symbol === 'OPEN') {
      const now = Math.floor(Date.now() / 1000);
      const doc = structuredClone(CHART_FIXTURES['AAPL:1d:5m']);
      const meta = doc.chart.result[0].meta;
      meta.symbol = 'OPEN';
      meta.longName = 'Open Session Test Co.';
      meta.shortName = 'Open Session Test Co.';
      meta.currentTradingPeriod = {
        pre: { timezone: 'EST', start: now - 3600, end: now - 1800, gmtoffset: -18000, current: false },
        regular: { timezone: 'EST', start: now - 600, end: now + 600, gmtoffset: -18000, current: true },
        post: { timezone: 'EST', start: now + 700, end: now + 1800, gmtoffset: -18000, current: false },
      };
      return jsonResponse(doc);
    }
    const key = `${symbol}:${url.searchParams.get('range')}:${url.searchParams.get('interval')}`;
    if (CHART_FIXTURES[key]) return jsonResponse(structuredClone(CHART_FIXTURES[key]));
    return jsonResponse(
      { chart: { result: null, error: { code: 'Not Found', description: `No fixture for ${key}` } } },
      404
    );
  }

  if (url.pathname === '/ws/fundamentals-timeseries/v1/finance/timeseries/AAPL') {
    return jsonResponse(structuredClone(FUNDAMENTALS_FIXTURE));
  }
  if (url.pathname === '/v1/finance/search') {
    return jsonResponse(structuredClone(SEARCH_FIXTURE));
  }

  return jsonResponse({ finance: { error: { description: `No fixture route for ${url.pathname}` } } }, 404);
}

function chartRequests(symbol) {
  return requests.filter((req) => req.pathname === `/v8/finance/chart/${symbol}`);
}

test('Yahoo Finance primary path (API fixtures, no fallback)', async (t) => {
  globalThis.fetch = fixtureFetch;
  const yahoo = await import('../server/yahoo.js');

  t.after(() => {
    globalThis.fetch = originalFetch;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await t.test('getQuotes builds quotes from Yahoo charts, falls back to Yahoo host 2, and never calls CNBC', async () => {
    assert.equal(yahoo.isYahooCoolingDown(), false);
    const { quotes, errors } = await yahoo.getQuotes(['AAPL', 'MSFT', 'AAPL', 'SPY']);
    assert.equal(errors.size, 0);
    assert.equal(quotes.size, 3);

    const aapl = quotes.get('AAPL');
    assert.ok(aapl);
    assert.equal(aapl.symbol, 'AAPL');
    assert.equal(aapl.name, 'Apple Inc.');
    assert.equal(aapl.shortName, 'Apple Inc.');
    assert.equal(aapl.exchange, 'NasdaqGS');
    assert.equal(aapl.currency, 'USD');
    assert.equal(aapl.instrumentType, 'EQUITY');
    assert.equal(aapl.price, 337.76);
    assert.equal(aapl.previousClose, 328.72);
    assert.ok(Math.abs(aapl.change - 9.04) < 1e-9);
    assert.ok(Math.abs(aapl.changePercent - (9.04 / 328.72) * 100) < 1e-9);
    assert.equal(aapl.open, 329.8);
    assert.equal(aapl.dayHigh, 339.2);
    assert.equal(aapl.dayLow, 329.05);
    assert.equal(aapl.fiftyTwoWeekHigh, 345);
    assert.equal(aapl.fiftyTwoWeekLow, 218.5);
    assert.equal(aapl.volume, 48321000);
    assert.equal(aapl.marketTime, 1765812420);
    assert.equal(aapl.marketState, 'Market closed');
    assert.equal(aapl.timezone, 'America/New_York');
    assert.equal(aapl.source, 'Yahoo Finance');
    assert.deepEqual(aapl.sparkline, [330.4, 330.35, 330.85, 331.25, 331.95, 332.6, 333.8, 334.25, 335.55, 336.2, 337.76]);
    assert.equal(aapl.sparkline.length, 11);
    assert.equal(aapl.timestamps.length, 11);
    assert.equal(aapl.timestamps[2], 1765809600);
    // The null-close bar at 1765809900 must be dropped from both arrays.
    assert.equal(aapl.timestamps[3], 1765810200);
    assert.equal(aapl.timestamps.includes(1765809900), false);

    const msft = quotes.get('MSFT');
    assert.ok(msft);
    assert.equal(msft.name, 'Microsoft Corporation');
    assert.equal(msft.price, 512.4);
    assert.equal(msft.previousClose, 508.1);
    assert.ok(Math.abs(msft.change - 4.3) < 1e-9);
    assert.equal(msft.source, 'Yahoo Finance');

    const spy = quotes.get('SPY');
    assert.ok(spy);
    assert.equal(spy.name, 'SPDR S&P 500 ETF Trust');
    assert.equal(spy.exchange, 'NYSE Arca');
    assert.equal(spy.instrumentType, 'ETF');
    assert.equal(spy.price, 727.39);
    assert.equal(spy.previousClose, 724.8);
    assert.ok(Math.abs(spy.change - 2.59) < 1e-9);
    assert.equal(spy.source, 'Yahoo Finance');

    const aaplRequests = chartRequests('AAPL');
    assert.equal(aaplRequests.length, 1);
    assert.equal(aaplRequests[0].host, 'query1.finance.yahoo.com');
    assert.equal(aaplRequests[0].params.range, '1d');
    assert.equal(aaplRequests[0].params.interval, '5m');
    assert.equal(aaplRequests[0].params.includePrePost, 'false');
    assert.equal(aaplRequests[0].params.events, 'div,split');

    const spyRequests = chartRequests('SPY');
    assert.deepEqual(
      spyRequests.map((req) => req.host),
      ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']
    );
    assert.ok(requests.every((req) => /^query[12]\.finance\.yahoo\.com$/.test(req.host)));
  });

  await t.test('getQuote derives an open market state from currentTradingPeriod', async () => {
    const openQuote = await yahoo.getQuote('OPEN');
    assert.equal(openQuote.source, 'Yahoo Finance');
    assert.equal(openQuote.symbol, 'OPEN');
    assert.equal(openQuote.name, 'Open Session Test Co.');
    assert.equal(openQuote.marketState, 'Market open');
  });

  await t.test('getChart and getDaily serve all ranges from Yahoo with the right range and interval', async () => {
    const expected = [
      ['1d', '5m', 11, 328.72],
      ['5d', '30m', 8, 322.1],
      ['1m', '1d', 10, 299.8],
      ['6m', '1d', 8, 252.4],
      ['1y', '1d', 12, 220.15],
    ];
    for (const [range, interval, pointCount, previousClose] of expected) {
      const chart = await yahoo.getChart('AAPL', range);
      assert.equal(chart.symbol, 'AAPL');
      assert.equal(chart.range, range);
      assert.equal(chart.interval, interval);
      assert.equal(chart.currency, 'USD');
      assert.equal(chart.timezone, 'America/New_York');
      assert.equal(chart.previousClose, previousClose);
      assert.equal(chart.last, 337.76);
      assert.equal(chart.source, 'Yahoo Finance');
      assert.equal(chart.points.length, pointCount);
      assert.equal(chart.points.at(-1).c, 337.76);
      assert.ok(chart.points.every((point) => Number.isFinite(point.t) && Number.isFinite(point.c)));
    }

    await assert.rejects(
      () => yahoo.getChart('AAPL', '2y'),
      (err) => err.status === 400 && /Unsupported chart range/.test(err.message)
    );

    const aaplRequests = chartRequests('AAPL');
    assert.equal(aaplRequests.length, 5);
    const keys = aaplRequests.map((req) => `${req.params.range}/${req.params.interval}`).sort();
    assert.deepEqual(keys, ['1d/5m', '1mo/1d', '1y/1d', '5d/30m', '6mo/1d']);
    assert.ok(aaplRequests.every((req) => req.params.includePrePost === 'false'));

    const daily = await yahoo.getDaily('AAPL');
    assert.equal(daily.meta.symbol, 'AAPL');
    assert.equal(daily.closes.length, 12);
    assert.equal(daily.highs.length, 12);
    assert.equal(daily.lows.length, 12);
    assert.equal(daily.opens.length, 12);
    assert.equal(daily.volumes.length, 12);
    assert.equal(daily.closes[0], 225.4);
    assert.equal(daily.closes[11], 337.76);
    assert.equal(daily.volumes[0], 40000000);
    assert.equal(daily.volumes[11], 62000000);
    // getDaily reuses the cached 1y/1d Yahoo chart request.
    assert.equal(chartRequests('AAPL').length, 5);
  });

  await t.test('getFundamentals and getOverview use Yahoo timeseries data and compute market cap', async () => {
    const fundamentals = await yahoo.getFundamentals('AAPL');
    assert.deepEqual(fundamentals, {
      marketCap: null,
      sharesOutstanding: 14800000000,
      sharesAsOf: '2025-09-30',
      peRatio: 31.5,
      peBasis: 'annual',
      peAsOf: '2025-09-30',
    });

    const request = requests.find(
      (req) => req.pathname === '/ws/fundamentals-timeseries/v1/finance/timeseries/AAPL'
    );
    assert.ok(request);
    assert.equal(request.host, 'query1.finance.yahoo.com');
    assert.equal(request.params.symbol, 'AAPL');
    assert.equal(request.params.merge, 'false');
    assert.equal(request.params.period1, '1577836800');
    assert.match(request.params.type, /annualPeRatio/);
    assert.match(request.params.type, /quarterlyOrdinarySharesNumber/);

    const requestCountBeforeOverview = requests.length;
    const overview = await yahoo.getOverview('AAPL');
    assert.equal(overview.source, 'Yahoo Finance');
    assert.equal(overview.price, 337.76);
    assert.equal(overview.marketCap, 14800000000 * 337.76);
    assert.equal(overview.sharesOutstanding, 14800000000);
    assert.equal(overview.sharesAsOf, '2025-09-30');
    assert.equal(overview.peRatio, 31.5);
    assert.equal(overview.peBasis, 'annual');
    assert.equal(overview.peAsOf, '2025-09-30');
    assert.equal(overview.avgVolume30, 51000000);
    // Quote, daily history, and fundamentals were all cached or reused from Yahoo requests above.
    assert.equal(requests.length, requestCountBeforeOverview);
  });

  await t.test('searchSymbols uses Yahoo search, removes unsupported quote types, and caches the query', async () => {
    const before = requests.length;
    const results = await yahoo.searchSymbols('apple');
    assert.equal(results.length, 4);
    assert.deepEqual(
      results.map((item) => item.symbol),
      ['AAPL', 'AAPL.MX', 'APC.DE', 'APLE']
    );
    assert.deepEqual(results[0], {
      symbol: 'AAPL',
      name: 'Apple Inc.',
      exchange: 'NASDAQ',
      type: 'EQUITY',
      typeLabel: 'Stock',
      sector: 'Technology',
    });
    assert.equal(results.some((item) => item.symbol.includes('=')), false);
    assert.equal(results.some((item) => item.type === 'OPTION'), false);

    assert.equal(requests.length, before + 1);
    const request = requests.at(-1);
    assert.equal(request.host, 'query2.finance.yahoo.com');
    assert.equal(request.pathname, '/v1/finance/search');
    assert.equal(request.params.q, 'apple');
    assert.equal(request.params.quotesCount, '10');
    assert.equal(request.params.newsCount, '0');
    assert.equal(request.params.enableFuzzyQuery, 'false');

    const cached = await yahoo.searchSymbols('APPLE');
    assert.deepEqual(cached, results);
    assert.equal(requests.length, before + 1);
  });

  await t.test('HTTP 429 starts the Yahoo cooldown and uses the local search directory without more Yahoo calls', async () => {
    mode = 'rate-limit';
    const before = requests.length;
    const localResults = await yahoo.searchSymbols('nvidia');
    assert.equal(yahoo.isYahooCoolingDown(), true);
    assert.equal(localResults[0].symbol, 'NVDA');
    assert.equal(localResults[0].name, 'NVIDIA Corporation');
    assert.equal(requests.length, before + 1);
    assert.equal(requests.at(-1).host, 'query2.finance.yahoo.com');

    const after429 = requests.length;
    const cachedResults = await yahoo.searchSymbols('tesla');
    assert.equal(cachedResults[0].symbol, 'TSLA');
    assert.equal(yahoo.isYahooCoolingDown(), true);
    // While cooling down, Yahoo is not called at all.
    assert.equal(requests.length, after429);
    mode = 'fixtures';
  });
});
