import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-ideas-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const {
  IDEA_UNIVERSE,
  IDEA_LIST_LIMIT,
  SHORT_WARNING,
  BUY_RULES,
  SHORT_RULES,
  computeIdeaMetrics,
  scoreBuyParts,
  scoreShortParts,
  buildBuyIdea,
  buildShortIdea,
  buildIdeas,
  loadIdeaInputs,
} = await import('../server/ideas.js');
const { app } = await import('../server/index.js');

const originalFetch = globalThis.fetch;

function closeTo(actual, expected, epsilon = 1e-6, label = '') {
  assert.equal(typeof actual, 'number', `${label} should be a number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: expected ${expected}, got ${actual}`);
}

function linearSeries({ days = 250, start = 50, end = 100, volume = 1000, recentVolume = null, recentDays = 10 } = {}) {
  const closes = [];
  const volumes = [];
  for (let i = 0; i < days; i += 1) {
    closes.push(start + ((end - start) * i) / (days - 1));
    volumes.push(recentVolume != null && i >= days - recentDays ? recentVolume : volume);
  }
  return {
    timestamps: closes.map((_, i) => 1700000000 + i * 86400),
    opens: [...closes],
    highs: closes.map((value) => value * 1.01),
    lows: closes.map((value) => value * 0.99),
    closes,
    volumes,
  };
}

function makeQuote(overrides = {}) {
  return {
    symbol: 'BUYCO',
    name: 'Buy Test Corp',
    exchange: 'NASDAQ',
    currency: 'USD',
    price: 100,
    changePercent: 1.5,
    marketCap: 2e9,
    peRatio: 9,
    peBasis: 'latest reported',
    source: 'CNBC',
    ...overrides,
  };
}

// Rising series: price 100, steadily up for a year.
const BUY_SERIES = linearSeries({ start: 50, end: 100, recentVolume: 2000 });
// Falling series: price 50, steadily down for a year.
const SHORT_SERIES = linearSeries({ start: 100, end: 50, recentVolume: 3000 });
const BUY_QUOTE = makeQuote();
const SHORT_QUOTE = makeQuote({
  symbol: 'SHORTY',
  name: 'Short Test Corp',
  price: 50,
  changePercent: -2.1,
  marketCap: 1.5e9,
  peRatio: -5,
});

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const BASE_TIME = 1760000000;

function cnbcBars(series) {
  return {
    barData: {
      priceBars: series.closes.map((close, i) => ({
        tradeTimeinMills: String((BASE_TIME + i * 86400) * 1000),
        open: String(close),
        high: String(close * 1.01),
        low: String(close * 0.99),
        close: String(close),
        volume: String(series.volumes[i]),
      })),
    },
  };
}

function cnbcRow(quote, { pe, cap } = {}) {
  const peValue = pe === undefined ? quote.peRatio : pe;
  const capValue = cap === undefined ? quote.marketCap : cap;
  return {
    symbol: quote.symbol,
    name: quote.name,
    exchange: quote.exchange,
    currencyCode: quote.currency,
    last: String(quote.price),
    change: '1.20',
    change_pct: `${quote.changePercent}%`,
    previous_day_closing: String(Number((quote.price - 1.2).toFixed(2))),
    volume: '2,000,000',
    mktcapView: capValue == null ? '--' : capValue >= 1e9 ? `${(capValue / 1e9).toFixed(2)}B` : `${(capValue / 1e6).toFixed(2)}M`,
    sharesout: '20.00M',
    pe: peValue == null ? '--' : String(peValue),
    yrhiprice: String(quote.price * 1.2),
    yrloprice: String(quote.price * 0.8),
    type: 'STOCK',
  };
}

function yahooChartDoc(quote, series, { intraday = false } = {}) {
  const sliceCount = intraday ? 8 : series.closes.length;
  const closes = series.closes.slice(-sliceCount);
  const volumes = series.volumes.slice(-sliceCount);
  const firstTimestamp = 1700000000 + (series.closes.length - sliceCount) * 86400;
  return {
    chart: {
      result: [
        {
          meta: {
            symbol: quote.symbol,
            longName: quote.name,
            shortName: quote.name,
            currency: 'USD',
            exchangeTimezoneName: 'America/New_York',
            fullExchangeName: quote.exchange,
            instrumentType: 'EQUITY',
            regularMarketPrice: quote.price,
            chartPreviousClose: quote.price - 1.2,
            previousClose: quote.price - 1.2,
            regularMarketChangePercent: quote.changePercent,
          },
          timestamp: closes.map((_, i) => firstTimestamp + i * 86400),
          indicators: {
            quote: [
              {
                open: [...closes],
                high: closes.map((value) => value * 1.01),
                low: closes.map((value) => value * 0.99),
                close: [...closes],
                volume: [...volumes],
              },
            ],
          },
        },
      ],
      error: null,
    },
  };
}

test('Stock ideas: scoring, reasons and API', async (t) => {
  await t.test('universe is a clean list of unique stock symbols', () => {
    assert.ok(IDEA_UNIVERSE.length >= 60, 'universe should hold a broad set of niche stocks');
    assert.equal(new Set(IDEA_UNIVERSE).size, IDEA_UNIVERSE.length);
    for (const symbol of IDEA_UNIVERSE) {
      assert.match(symbol, /^[A-Z]{1,5}$/);
    }
    // Famous mega caps must not be in the scan list.
    for (const megaCap of ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO']) {
      assert.equal(IDEA_UNIVERSE.includes(megaCap), false, `${megaCap} must not be in the ideas universe`);
    }
    assert.ok(SHORT_WARNING.includes('go against you'));
    assert.ok(SHORT_WARNING.includes('lose more than you put in'));
  });

  await t.test('metrics come straight from daily candles, volume and the live price', () => {
    const metrics = computeIdeaMetrics(BUY_QUOTE, BUY_SERIES);
    assert.ok(metrics);
    closeTo(metrics.return1M, (100 / (50 + (50 * 228) / 249) - 1) * 100, 1e-9, 'return1M');
    closeTo(metrics.return3M, (100 / (50 + (50 * 186) / 249) - 1) * 100, 1e-9, 'return3M');
    const sma50 = BUY_SERIES.closes.slice(-50).reduce((sum, v) => sum + v, 0) / 50;
    const sma200 = BUY_SERIES.closes.slice(-200).reduce((sum, v) => sum + v, 0) / 200;
    closeTo(metrics.sma50, sma50, 1e-9, 'sma50');
    closeTo(metrics.sma200, sma200, 1e-9, 'sma200');
    closeTo(metrics.priceVsSma50Percent, (100 / sma50 - 1) * 100, 1e-9, 'price vs sma50');
    closeTo(metrics.sma50VsSma200Percent, (sma50 / sma200 - 1) * 100, 1e-9, 'sma50 vs sma200');
    closeTo(metrics.volumeRatio, 2000 / 1200, 1e-9, 'volume ratio');
    assert.equal(metrics.upWeeks, 13);
    assert.equal(metrics.downWeeks, 0);
    assert.equal(metrics.weeksCounted, 13);
    assert.equal(metrics.bars, 250);

    // Too little history means no metrics and no idea.
    assert.equal(computeIdeaMetrics(BUY_QUOTE, linearSeries({ days: 40 })), null);
    assert.equal(computeIdeaMetrics({ ...BUY_QUOTE, price: 0 }, BUY_SERIES), null);
    assert.equal(computeIdeaMetrics(BUY_QUOTE, null), null);
  });

  await t.test('a steadily rising, low P/E small cap becomes a buy idea with a matching reason', () => {
    const metrics = computeIdeaMetrics(BUY_QUOTE, BUY_SERIES);
    const parts = scoreBuyParts(metrics, BUY_QUOTE);
    assert.equal(parts.primary, 37);
    assert.equal(parts.secondary, 33);
    assert.equal(parts.score, 70);
    assert.ok(parts.primary <= 60 && parts.secondary <= 40);

    const idea = buildBuyIdea(BUY_QUOTE, metrics);
    assert.ok(idea);
    assert.equal(idea.symbol, 'BUYCO');
    assert.equal(idea.score, 70);
    assert.deepEqual(idea.scoreParts, { primary: 37, secondary: 33 });
    assert.equal(idea.price, 100);
    assert.equal(idea.marketCap, 2e9);
    assert.equal(idea.peRatio, 9);
    assert.match(idea.reason, /Up 4\.4% in 1 month and 14\.5% in 3 months\./);
    assert.match(idea.reason, /It rose in 13 of the last 13 weeks\./);
    assert.match(idea.reason, /The price is [\d.]+% above its 50-day average, and the 50-day average is [\d.]+% above the 200-day average\./);
    assert.match(idea.reason, /P\/E is 9\.0 and market cap is \$2\.00B\./);
    assert.match(idea.reason, /10-day average volume is 1\.67 times the 50-day average\./);
    assert.equal(idea.reason, buildBuyIdea(BUY_QUOTE, metrics).reason);
  });

  await t.test('buy rules keep out mega caps, high P/E, negative P/E, spikes and weak momentum', () => {
    const metrics = computeIdeaMetrics(BUY_QUOTE, BUY_SERIES);
    // The stock's own numbers decide, never a hard-coded name.
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, marketCap: 50e9 }, metrics), null, 'mega cap');
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, marketCap: 10.01e9 }, metrics), null, 'above the cap limit');
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, marketCap: 200e6 }, metrics), null, 'too small');
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, marketCap: null }, metrics), null, 'missing market cap');
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, peRatio: 30.01 }, metrics), null, 'P/E above 30');
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, peRatio: -4 }, metrics), null, 'negative P/E');
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, peRatio: null }, metrics), null, 'missing P/E');
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, peRatio: 0 }, metrics), null, 'zero P/E');

    const fallingMetrics = computeIdeaMetrics({ ...BUY_QUOTE, price: 50 }, SHORT_SERIES);
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, price: 50 }, fallingMetrics), null, 'falling stock');

    // A sharp spike far above the 50-day average is not a steady move.
    const spikeCloses = Array.from({ length: 250 }, (_, i) => (i < 240 ? 50 + (50 * i) / 249 : 200));
    const spikeMetrics = computeIdeaMetrics({ ...BUY_QUOTE, price: 200 }, { ...BUY_SERIES, closes: spikeCloses });
    assert.ok(spikeMetrics);
    assert.ok(spikeMetrics.priceVsSma50Percent > BUY_RULES.maxAboveSma50Percent);
    assert.ok(spikeMetrics.sma50 > spikeMetrics.sma200, 'the spike fixture is otherwise a valid buy setup');
    assert.equal(buildBuyIdea({ ...BUY_QUOTE, price: 200 }, spikeMetrics), null, 'spike above the 50-day average');

    // Only 4 of 13 up weeks fails the steady-move check.
    const choppyCloses = [...BUY_SERIES.closes];
    for (let i = 1; i <= 13; i += 1) {
      const prev = choppyCloses[249 - (14 - i) * 5];
      choppyCloses[249 - (13 - i) * 5] = i % 3 === 0 ? prev * 1.06 : prev * 0.985;
    }
    const choppyMetrics = computeIdeaMetrics(BUY_QUOTE, { ...BUY_SERIES, closes: choppyCloses });
    assert.equal(choppyMetrics.upWeeks, 4);
    assert.equal(choppyMetrics.downWeeks, 9);
    assert.ok(choppyMetrics.upWeeks < 13 * BUY_RULES.minUpWeekShare);
    assert.equal(buildBuyIdea(BUY_QUOTE, choppyMetrics), null, 'not enough up weeks');
  });

  await t.test('a falling, overvalued stock becomes a short idea; missing figures are stated', () => {
    const metrics = computeIdeaMetrics(SHORT_QUOTE, SHORT_SERIES);
    const parts = scoreShortParts(metrics, SHORT_QUOTE);
    assert.equal(parts.primary, 44);
    assert.equal(parts.secondary, 40);
    assert.equal(parts.score, 84);

    const idea = buildShortIdea(SHORT_QUOTE, metrics);
    assert.ok(idea);
    assert.equal(idea.symbol, 'SHORTY');
    assert.equal(idea.score, 84);
    assert.deepEqual(idea.scoreParts, { primary: 44, secondary: 40 });
    assert.match(idea.reason, /Down 7\.8% in 1 month and 20\.2% in 3 months\./);
    assert.match(idea.reason, /It fell in 13 of the last 13 weeks\./);
    assert.match(idea.reason, /below its 50-day average, and the 50-day average is [\d.]+% below the 200-day average\./);
    assert.match(idea.reason, /P\/E is negative, so the company is losing money\./);
    assert.match(idea.reason, /Market cap is \$1\.50B\./);
    assert.match(idea.reason, /10-day average volume is 2\.14 times the 50-day average\./);

    // A low P/E stock can still be a short if it is falling hard; the reason says why it is on the list.
    const lowPeQuote = { ...SHORT_QUOTE, peRatio: 7.76 };
    const lowPeParts = scoreShortParts(metrics, lowPeQuote);
    assert.equal(lowPeParts.secondary, 0);
    assert.equal(lowPeParts.score, 44);
    const lowPeIdea = buildShortIdea(lowPeQuote, metrics);
    assert.match(lowPeIdea.reason, /P\/E is 7\.8, so the short case rests on the weak price trend, not on high valuation\./);
    assert.match(lowPeIdea.reason, /Market cap is \$1\.50B\./);

    // Missing P/E and market cap are left out of the score and named in the reason.
    const missingQuote = { ...SHORT_QUOTE, peRatio: null, marketCap: null };
    const missingIdea = buildShortIdea(missingQuote, metrics);
    assert.ok(missingIdea);
    assert.equal(missingIdea.scoreParts.secondary, 0);
    assert.equal(missingIdea.score, 44);
    assert.equal(missingIdea.peRatio, null);
    assert.equal(missingIdea.marketCap, null);
    assert.match(missingIdea.reason, /P\/E is not available, so value was not scored\./);
    assert.match(missingIdea.reason, /Market cap is not available\./);

    // High P/E earns overvaluation points.
    const highPeParts = scoreShortParts(metrics, { ...SHORT_QUOTE, peRatio: 60 });
    assert.equal(highPeParts.secondary, 27);
    assert.match(buildShortIdea({ ...SHORT_QUOTE, peRatio: 60 }, metrics).reason, /P\/E is 60\.0, which is high\./);

    // Missing volume is stated, not invented.
    const noVolume = computeIdeaMetrics(SHORT_QUOTE, { ...SHORT_SERIES, volumes: SHORT_SERIES.volumes.map(() => 0) });
    assert.equal(noVolume.volumeRatio, null);
    assert.match(buildShortIdea(SHORT_QUOTE, noVolume).reason, /Volume data is not available\./);

    // No short idea for a stock in an uptrend.
    const upMetrics = computeIdeaMetrics(SHORT_QUOTE, BUY_SERIES);
    assert.equal(buildShortIdea({ ...SHORT_QUOTE, price: 100 }, upMetrics), null);
    assert.equal(buildShortIdea({ ...SHORT_QUOTE, price: 50 }, computeIdeaMetrics(SHORT_QUOTE, linearSeries({ days: 100, start: 100, end: 50 }))), null, 'no 200-day average');
  });

  await t.test('buildIdeas sorts by score, caps the lists at 8 and reports real counts', () => {
    const quotes = [];
    const history = new Map();
    for (let i = 0; i < 10; i += 1) {
      const symbol = `BUY${String(i).padStart(2, '0')}`;
      // Different P/E values give different value scores, so the order is predictable.
      quotes.push(makeQuote({ symbol, peRatio: 6 + i * 2, marketCap: 1e9 + i * 5e8 }));
      history.set(symbol, BUY_SERIES);
    }
    for (let i = 0; i < 9; i += 1) {
      const symbol = `SHRT${String(i).padStart(2, '0')}`;
      quotes.push(makeQuote({ symbol, price: 50, peRatio: -5 + i * 10, marketCap: 1.5e9 }));
      history.set(symbol, SHORT_SERIES);
    }
    quotes.push(makeQuote({ symbol: 'MEGA', marketCap: 80e9 }));
    history.set('MEGA', BUY_SERIES);
    quotes.push(makeQuote({ symbol: 'THIN', price: 100 }));
    history.set('THIN', linearSeries({ days: 30, start: 50, end: 100 }));
    quotes.push(makeQuote({ symbol: 'NODATA', price: 100 }));

    const result = buildIdeas({ quotes, history, universeSize: 120, generatedAt: 1234567890 });
    assert.equal(result.buy.length, IDEA_LIST_LIMIT);
    assert.equal(result.short.length, IDEA_LIST_LIMIT);
    assert.equal(result.buyCount, 10);
    assert.equal(result.shortCount, 9);
    assert.equal(result.listLimit, 8);
    assert.equal(result.universeSize, 120);
    assert.equal(result.scanned, 20, 'only symbols with enough daily history are counted');
    assert.equal(result.updatedAt, 1234567890);
    assert.equal(result.refreshMs, 30000);
    assert.equal(result.shortWarning, SHORT_WARNING);
    assert.match(result.rules.buy, /Buy ideas/);
    assert.match(result.rules.short, /Short ideas/);
    assert.equal(result.buy.some((idea) => idea.symbol === 'MEGA'), false);
    assert.equal(result.buy.some((idea) => idea.symbol === 'THIN'), false);
    assert.equal(result.buy.some((idea) => idea.symbol === 'NODATA'), false);
    for (let i = 1; i < result.buy.length; i += 1) {
      assert.ok(result.buy[i - 1].score >= result.buy[i].score, 'buy list is sorted by score');
    }
    for (let i = 1; i < result.short.length; i += 1) {
      assert.ok(result.short[i - 1].score >= result.short[i].score, 'short list is sorted by score');
    }
    for (const idea of [...result.buy, ...result.short]) {
      assert.equal(idea.score, idea.scoreParts.primary + idea.scoreParts.secondary);
      assert.ok(idea.score >= 0 && idea.score <= 100);
      assert.ok(idea.scoreParts.primary >= 0 && idea.scoreParts.primary <= 60);
      assert.ok(idea.scoreParts.secondary >= 0 && idea.scoreParts.secondary <= 40);
      assert.ok(idea.reason.length > 30);
      assert.ok(idea.price > 0);
    }
    // The cheapest P/E with the smallest market cap ranks first among the buy fixtures.
    assert.equal(result.buy[0].symbol, 'BUY00');
    // Equal top scores fall back to the biggest 3-month drop, then to the symbol.
    assert.equal(result.short[0].symbol, 'SHRT00');
    assert.equal(result.short[0].score, 84);
    assert.ok(result.short[1].score <= result.short[0].score);
    // A stock cannot be on both lists.
    const buySymbols = new Set(result.buy.map((idea) => idea.symbol));
    assert.equal(result.short.some((idea) => buySymbols.has(idea.symbol)), false);
  });

  await t.test('ideas API returns live-built lists, requires sign-in and refreshes on its own cache', async () => {
    // These symbols are part of IDEA_UNIVERSE, so the batch request asks for them.
    const fixtures = {
      ANF: { quote: makeQuote({ symbol: 'ANF', name: 'Abercrombie Test Corp' }), series: BUY_SERIES },
      AEO: {
        quote: makeQuote({ symbol: 'AEO', name: 'American Eagle Test Corp', price: 100, peRatio: 14, marketCap: 3e9 }),
        series: BUY_SERIES,
      },
      HIMS: { quote: makeQuote({ symbol: 'HIMS', name: 'Hims Test Corp', price: 50, peRatio: -5, marketCap: 1.5e9 }), series: SHORT_SERIES },
      GRBK: {
        quote: makeQuote({ symbol: 'GRBK', name: 'Green Brick Test Corp', price: 50, peRatio: null, marketCap: null }),
        series: SHORT_SERIES,
        pe: null,
        cap: null,
      },
      NBIS: { quote: makeQuote({ symbol: 'NBIS', name: 'Mega Cap Test Corp', marketCap: 80e9, peRatio: 8 }), series: BUY_SERIES },
      JOBY: { quote: makeQuote({ symbol: 'JOBY', price: 100 }), series: linearSeries({ days: 30, start: 50, end: 100 }) },
    };
    const hits = [];
    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      hits.push(url.href);
      if (url.hostname === 'quote.cnbc.com') {
        const requested = (url.searchParams.get('symbols') || '').split('|').filter(Boolean);
        const rows = requested
          .filter((symbol) => fixtures[symbol])
          .map((symbol) => cnbcRow(fixtures[symbol].quote, { pe: fixtures[symbol].pe, cap: fixtures[symbol].cap }));
        return jsonResponse({ FormattedQuoteResult: { FormattedQuote: rows } });
      }
      if (url.hostname === 'ts-api.cnbc.com' && url.pathname.endsWith('/1M.json')) {
        const symbol = url.searchParams.get('symbol');
        if (fixtures[symbol]) return jsonResponse(cnbcBars(fixtures[symbol].series));
        return jsonResponse({ status: 'ERROR' }, 404);
      }
      throw new Error(`Unexpected external request in ideas test: ${url.href}`);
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
              resolve({ status: res.statusCode, setCookies: res.headers['set-cookie'] || [], data, text });
            });
          }
        );
        req.on('error', reject);
        if (payload !== null) req.write(payload);
        req.end();
      });
    }

    try {
      // Without a session the ideas are not available.
      const anonymous = await request('GET', '/api/ideas');
      assert.equal(anonymous.status, 401);
      assert.equal(anonymous.data.error, 'Sign in to continue.');

      const registered = await request('POST', '/api/auth/register', {
        body: { email: 'ideas-tester@example.com', password: 'Ideas-tester-123' },
      });
      assert.equal(registered.status, 201, registered.text);
      const raw = registered.setCookies.find((item) => item.startsWith('mp_session='));
      const cookie = raw.split(';')[0];

      const res = await request('GET', '/api/ideas', { cookie });
      assert.equal(res.status, 200, res.text);
      const data = res.data;
      assert.equal(data.universeSize, IDEA_UNIVERSE.length);
      assert.equal(data.scanned, 5, 'five fixtures have 200+ daily bars');
      assert.equal(data.buyCount, 2);
      assert.equal(data.shortCount, 2);
      assert.equal(data.buy.length, 2);
      assert.equal(data.short.length, 2);
      assert.equal(data.shortWarning, SHORT_WARNING);
      assert.ok(data.rules.buy.includes('$300 million to $10 billion'));
      assert.equal(typeof data.updatedAt, 'number');
      assert.equal(data.refreshMs, 30000);
      assert.match(data.source, /CNBC/);

      // Buy list: sorted, real numbers only, and the reason repeats the same figures.
      assert.deepEqual(data.buy.map((idea) => idea.symbol), ['ANF', 'AEO']);
      const top = data.buy[0];
      assert.equal(top.symbol, 'ANF');
      assert.equal(top.name, 'Abercrombie Test Corp');
      assert.equal(top.price, 100);
      assert.equal(top.marketCap, 2e9);
      assert.equal(top.peRatio, 9);
      assert.equal(top.score, 70);
      assert.deepEqual(top.scoreParts, { primary: 37, secondary: 33 });
      const expected1M = (100 / (50 + (50 * 228) / 249) - 1) * 100;
      const expected3M = (100 / (50 + (50 * 186) / 249) - 1) * 100;
      closeTo(top.metrics.return1M, expected1M, 1e-9, 'API return1M');
      closeTo(top.metrics.return3M, expected3M, 1e-9, 'API return3M');
      assert.match(top.reason, new RegExp(`Up ${Math.abs(expected1M).toFixed(1)}% in 1 month and ${Math.abs(expected3M).toFixed(1)}% in 3 months\\.`));
      assert.match(top.reason, /P\/E is 9\.0 and market cap is \$2\.00B\./);
      // AEO has the same chart but a higher P/E and larger cap, so it scores lower.
      assert.ok(data.buy[0].score > data.buy[1].score);
      assert.ok(data.buy[1].peRatio === 14 && data.buy[1].marketCap === 3e9);
      assert.equal(data.buy.some((idea) => idea.symbol === 'NBIS'), false, 'mega cap stays out');
      assert.equal(data.buy.some((idea) => idea.symbol === 'JOBY'), false, 'short history stays out');

      // Short list: missing P/E and market cap are named, not invented.
      assert.deepEqual(data.short.map((idea) => idea.symbol), ['HIMS', 'GRBK']);
      const short = data.short.find((idea) => idea.symbol === 'HIMS');
      assert.equal(short.price, 50);
      assert.equal(short.peRatio, -5);
      assert.equal(short.score, 84);
      assert.match(short.reason, /P\/E is negative, so the company is losing money\./);
      const noProfit = data.short.find((idea) => idea.symbol === 'GRBK');
      assert.equal(noProfit.peRatio, null);
      assert.equal(noProfit.marketCap, null);
      assert.equal(noProfit.scoreParts.secondary, 0);
      assert.match(noProfit.reason, /P\/E is not available, so value was not scored\./);
      assert.match(noProfit.reason, /Market cap is not available\./);

      // A second call inside the one-minute cache window reuses the same snapshot.
      const before = hits.length;
      const again = await request('GET', '/api/ideas', { cookie });
      assert.equal(again.status, 200);
      assert.equal(again.data.updatedAt, data.updatedAt);
      assert.equal(hits.length, before, 'cache hit makes no new market data requests');
      assert.ok(hits.some((url) => url.includes('quote.cnbc.com')));
      assert.ok(hits.some((url) => url.includes('/1M.json?symbol=ANF')));
    } finally {
      server.close();
    }
  });

  await t.test('ideas data falls back to the stock-page data path when the CNBC batch fails', async () => {
    const yahooQuoteA = makeQuote({ symbol: 'YBOVA', name: 'Yahoo Buy Corp', price: 100, peRatio: 9, marketCap: 2e9 });
    const yahooQuoteB = makeQuote({
      symbol: 'YSHRT',
      name: 'Yahoo Short Corp',
      price: 50,
      peRatio: -5,
      marketCap: 1.5e9,
    });
    const yahooSeriesA = linearSeries({ start: 50, end: 100, recentVolume: 2000 });
    const yahooSeriesB = linearSeries({ start: 100, end: 50, recentVolume: 3000 });
    const seen = [];
    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      seen.push(url.href);
      if (url.hostname === 'quote.cnbc.com') return jsonResponse({ error: 'blocked' }, 503);
      const isYahoo = url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com';
      if (isYahoo) {
        const chartMatch = url.pathname.match(/^\/v8\/finance\/chart\/([^/]+)$/);
        if (chartMatch) {
          const symbol = decodeURIComponent(chartMatch[1]);
          const isA = symbol === 'YBOVA';
          const quote = isA ? yahooQuoteA : yahooQuoteB;
          const series = isA ? yahooSeriesA : yahooSeriesB;
          return jsonResponse(yahooChartDoc(quote, series, { intraday: url.searchParams.get('interval') === '5m' }));
        }
        if (url.pathname.startsWith('/ws/fundamentals-timeseries/')) {
          const symbol = decodeURIComponent(url.pathname.split('/').pop());
          const isA = symbol === 'YBOVA';
          return jsonResponse({
            timeseries: {
              result: [
                {
                  meta: { type: ['annualOrdinarySharesNumber'] },
                  annualOrdinarySharesNumber: [
                    { reportedValue: { raw: isA ? 20000000 : 30000000 }, asOfDate: '2025-12-31' },
                  ],
                },
                {
                  meta: { type: ['annualPeRatio'] },
                  annualPeRatio: [{ reportedValue: { raw: isA ? 9 : -5 }, asOfDate: '2025-12-31' }],
                },
              ],
            },
          });
        }
      }
      throw new Error(`Unexpected external request in fallback test: ${url.href}`);
    };

    try {
      const { quotes, history } = await loadIdeaInputs(['YBOVA', 'YSHRT']);
      assert.equal(quotes.length, 2);
      assert.ok(seen.some((url) => url.includes('quote.cnbc.com')), 'tries the CNBC batch first');
      assert.ok(seen.some((url) => url.includes('/v8/finance/chart/YBOVA')), 'uses the Yahoo chart path as backup');
      const a = quotes.find((quote) => quote.symbol === 'YBOVA');
      const b = quotes.find((quote) => quote.symbol === 'YSHRT');
      assert.equal(a.source, 'Yahoo Finance');
      assert.equal(a.price, 100);
      assert.equal(a.marketCap, 2e9);
      assert.equal(a.peRatio, 9);
      assert.equal(b.price, 50);
      assert.equal(b.marketCap, 1.5e9);
      assert.equal(b.peRatio, -5);
      assert.equal(history.get('YBOVA').closes.length, 250);
      assert.equal(history.get('YSHRT').closes.length, 250);

      const built = buildIdeas({ quotes, history, universeSize: 2 });
      assert.equal(built.scanned, 2);
      assert.deepEqual(built.buy.map((idea) => idea.symbol), ['YBOVA']);
      assert.deepEqual(built.short.map((idea) => idea.symbol), ['YSHRT']);
      assert.equal(built.buy[0].source, 'Yahoo Finance');
      assert.equal(built.buy[0].score, 70);
      assert.equal(built.short[0].score, 84);
    } finally {
      globalThis.fetch = originalFetch;
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
