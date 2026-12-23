import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-newsletters-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const nl = await import('../server/newsletters.js');
const { app } = await import('../server/index.js');

const originalFetch = globalThis.fetch;

// ---------------------------------------------------------------------------
// Mock market data: CNBC daily bars, CNBC batch quotes, and RSS news feeds.
// ---------------------------------------------------------------------------

const NOW = Date.now();
const TODAY_KEY = nl.etDateKey(NOW);
const API_DATE = nl.latestCompletedTradingDate(NOW);
const SERIES_END = TODAY_KEY > '2026-12-24' ? TODAY_KEY : '2026-12-24';

const SPECIAL_MOVES = {
  AAPL: 4.2,
  MSFT: -3.6,
  NVDA: 5.8,
  TSLA: -5.3,
  GOOGL: -3.9,
  META: 3.4,
  AMZN: 1.8,
  COST: 2.4,
  '^GSPC': 0.52,
  '^IXIC': -0.41,
  '^DJI': 0.18,
  XLK: -2.1,
  XLF: 0.6,
  XLE: 1.5,
  XLV: 0.3,
  XLY: 0.45,
  XLP: 0.8,
  XLI: -0.2,
  XLB: 0.1,
  XLRE: 0.7,
  XLU: 0.55,
  XLC: 0.9,
};

const NAME_BY_SYMBOL = {
  '^GSPC': 'S&P 500 Index',
  '^IXIC': 'NASDAQ Composite',
  '^DJI': 'Dow Jones Industrial Average',
  'BTC-USD': 'Bitcoin USD',
  XLK: 'Technology Select Sector SPDR Fund',
  XLE: 'Energy Select Sector SPDR Fund',
};

const CNBC_MAP = { '^GSPC': '.SPX', '^IXIC': '.IXIC', '^DJI': '.DJI', 'BTC-USD': 'BTC=' };
const CNBC_REVERSE = { '.SPX': '^GSPC', '.IXIC': '^IXIC', '.DJI': '^DJI', 'BTC=': 'BTC-USD' };

function round2(value) {
  return Math.round(value * 100) / 100;
}

function hashStr(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash;
}

// Recent dates carry the fixed moves above so gainers, losers and index moves are predictable.
function dailyMove(symbol, dateKey) {
  if (dateKey >= '2026-12-22' && SPECIAL_MOVES[symbol] !== undefined) return SPECIAL_MOVES[symbol];
  return (hashStr(`${symbol}|${dateKey}`) % 300) / 100 - 1.5;
}

function weekdaysEndingAt(endKey, count) {
  const dates = [];
  let cursor = endKey;
  while (dates.length < count) {
    const day = nl.dayOfWeekKey(cursor);
    if (day >= 1 && day <= 5) dates.push(cursor);
    cursor = nl.addDaysKey(cursor, -1);
  }
  return dates.reverse();
}

const barsCache = new Map();

function mockBars(symbol) {
  if (barsCache.has(symbol)) return barsCache.get(symbol);
  const dates = weekdaysEndingAt(SERIES_END, 300);
  let price = 100;
  const out = dates.map((dateKey) => {
    price *= 1 + dailyMove(symbol, dateKey) / 100;
    return {
      dateKey,
      close: Math.round(price * 1e6) / 1e6,
      ts: nl.etWallTimeToMs(dateKey, 0, 0) / 1000,
    };
  });
  barsCache.set(symbol, out);
  return out;
}

function mockClose(symbol, dateKey) {
  const bars = mockBars(symbol);
  return bars.find((bar) => bar.dateKey === dateKey)?.close ?? null;
}

function mockBarMove(symbol, dateKey) {
  const bars = mockBars(symbol);
  const index = bars.findIndex((bar) => bar.dateKey === dateKey);
  if (index <= 0) return null;
  const close = bars[index].close;
  const previousClose = bars[index - 1].close;
  return {
    close,
    previousClose,
    changePercent: round2((close / previousClose - 1) * 100),
  };
}

function mockLiveQuote(symbol) {
  const previousClose = round2(80 + (hashStr(`live|${symbol}`) % 4000) / 100);
  const changePercent =
    SPECIAL_MOVES[symbol] !== undefined
      ? SPECIAL_MOVES[symbol]
      : round2((hashStr(`live-move|${symbol}`) % 300) / 100 - 1.5);
  const price = round2(previousClose * (1 + changePercent / 100));
  return { price, previousClose, change: round2(price - previousClose), changePercent };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function textResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'application/xml' } });
}

function xmlEscape(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function rssXml(items) {
  const rows = items
    .map(
      (item) =>
        `<item><title>${xmlEscape(item.title)}</title><link>${xmlEscape(item.link)}</link>` +
        `<description>${xmlEscape(item.description || '')}</description>` +
        `<pubDate>${new Date(item.at).toUTCString()}</pubDate><source>${xmlEscape(item.source)}</source></item>`
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Test feed</title>${rows}</channel></rss>`;
}

function marketFeedXml(source) {
  const items = [];
  const add = (title, dateKey, hour, minute, slug) =>
    items.push({
      title,
      link: `https://example.com/market/${slug}`,
      description: 'Test market story.',
      at: nl.etWallTimeToMs(dateKey, hour, minute),
      source,
    });
  add(`Market wrap for ${API_DATE}`, API_DATE, 15, 5, `wrap-${API_DATE}`);
  if (API_DATE !== '2026-12-22') add('Market wrap for 2026-12-22', '2026-12-22', 15, 5, 'wrap-2026-12-22');
  add(`Morning update after ${API_DATE}`, nl.addDaysKey(API_DATE, 1), 8, 0, `morning-${API_DATE}`);
  add(`Earlier story before ${API_DATE}`, nl.addDaysKey(API_DATE, -2), 11, 0, `earlier-${API_DATE}`);
  items.push({
    title: 'Latest market headline',
    link: 'https://example.com/market/latest',
    description: 'The newest story.',
    at: NOW - 10 * 60 * 1000,
    source,
  });
  return rssXml(items);
}

function stockFeedXml(symbol) {
  const dates = Array.from(
    new Set(['2026-12-22', API_DATE, nl.addDaysKey(API_DATE, -1), nl.addDaysKey(API_DATE, -2), nl.addDaysKey(API_DATE, -3)])
  )
    .sort()
    .reverse();
  return rssXml(
    dates.map((dateKey) => ({
      title: `${symbol} test headline for ${dateKey}`,
      link: `https://example.com/stock/${symbol}/${dateKey}`,
      description: 'Test stock story.',
      at: nl.etWallTimeToMs(dateKey, 10, 30),
      source: 'Yahoo Finance',
    }))
  );
}

const hits = [];

function installFetchMock() {
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    hits.push(url.href);
    if (url.hostname === 'ts-api.cnbc.com' && url.pathname.endsWith('/1M.json')) {
      const mapped = url.searchParams.get('symbol') || '';
      const symbol = CNBC_REVERSE[mapped] || mapped;
      const bars = mockBars(symbol);
      return jsonResponse({
        barData: {
          priceBars: bars.map((bar) => ({
            tradeTimeinMills: String(bar.ts * 1000),
            open: String(bar.close),
            high: String(bar.close * 1.01),
            low: String(bar.close * 0.99),
            close: String(bar.close),
            volume: '1500000',
          })),
        },
      });
    }
    if (url.hostname === 'quote.cnbc.com') {
      const requested = (url.searchParams.get('symbols') || '').split('|').filter(Boolean);
      const rows = requested.map((mapped) => {
        const symbol = CNBC_REVERSE[mapped] || mapped;
        const quote = mockLiveQuote(symbol);
        return {
          symbol: mapped,
          name: NAME_BY_SYMBOL[symbol] || `${symbol} Test Corp`,
          exchange: 'NASDAQ',
          currencyCode: 'USD',
          last: String(quote.price),
          change: String(quote.change),
          change_pct: `${quote.changePercent}%`,
          previous_day_closing: String(quote.previousClose),
          volume: '1,500,000',
          mktcapView: '5.00B',
          sharesout: '50.00M',
          pe: '18.5',
          yrhiprice: String(round2(quote.price * 1.3)),
          yrloprice: String(round2(quote.price * 0.7)),
          type: 'STOCK',
        };
      });
      return jsonResponse({ FormattedQuoteResult: { FormattedQuote: rows } });
    }
    if (url.hostname === 'www.cnbc.com') return textResponse(marketFeedXml('CNBC'));
    if (url.hostname === 'feeds.content.dowjones.io') return textResponse(marketFeedXml('MarketWatch'));
    if (url.hostname === 'feeds.finance.yahoo.com') {
      return textResponse(stockFeedXml(url.searchParams.get('s') || 'TEST'));
    }
    if (url.hostname === 'query1.finance.yahoo.com' || url.hostname === 'query2.finance.yahoo.com') {
      return jsonResponse({ error: 'rate limited' }, 429);
    }
    if (url.hostname === 'www.bing.com' || url.hostname === 'news.google.com') {
      return textResponse(rssXml([]));
    }
    throw new Error(`Unexpected external request: ${url.href}`);
  };
}

function makeRequester(port) {
  return function request(method, route, { body, cookie } = {}) {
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
  };
}

function sessionCookie(res) {
  const raw = (res.setCookies || []).find((item) => item.startsWith('mp_session='));
  return raw ? raw.split(';')[0] : '';
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('Market Pulse newsletters', async (t) => {
  installFetchMock();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const request = makeRequester(port);

  let userA = null;
  let userB = null;
  let userC = null;

  try {
    await t.test('daily clock: yesterday after close is the issue date before the close, today after it', () => {
      const at = (dateKey, hour, minute = 0) => nl.etWallTimeToMs(dateKey, hour, minute);
      assert.equal(nl.etDateKey(at('2026-12-23', 12, 0)), '2026-12-23');
      assert.equal(new Date(at('2026-12-23', 0, 0)).toISOString(), '2026-12-23T05:00:00.000Z', 'EST midnight is 05:00 UTC');
      assert.equal(new Date(at('2026-07-04', 0, 0)).toISOString(), '2026-07-04T04:00:00.000Z', 'EDT midnight is 04:00 UTC');
      assert.equal(nl.etDateKey(at('2026-03-08', 0, 0)), '2026-03-08', 'DST start midnight is still the same Eastern day');
      assert.equal(nl.etDateKey(at('2026-11-01', 0, 30)), '2026-11-01', 'DST end midnight is still the same Eastern day');

      // Wednesday, December 23, 2026: before the close the newest finished session is Tuesday the 22nd.
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-23', 9, 30)), '2026-12-22');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-23', 12, 0)), '2026-12-22');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-23', 16, 5)), '2026-12-22', 'closing data needs a few minutes');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-23', 16, 15)), '2026-12-23');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-23', 16, 30)), '2026-12-23');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-23', 23, 59)), '2026-12-23');

      // Weekend and the Christmas holiday (Friday, December 25) roll back to Thursday the 24th.
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-24', 13, 10)), '2026-12-23', 'early close day needs a few minutes');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-24', 13, 20)), '2026-12-24', 'early close day settles after 1 PM');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-25', 17, 0)), '2026-12-24', 'Christmas holiday');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-26', 10, 0)), '2026-12-24', 'Saturday');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-27', 18, 0)), '2026-12-24', 'Sunday');
      assert.equal(nl.latestCompletedTradingDate(at('2026-12-28', 9, 0)), '2026-12-24', 'Monday before the open');
      assert.equal(nl.previousTradingDate('2026-12-28'), '2026-12-24');
      assert.equal(nl.isTradingDay('2026-12-25'), false);
      assert.equal(nl.isTradingDay('2026-12-24'), true);

      // The extra issue resets at Eastern midnight, the day after the current Eastern date.
      const evening = at('2026-12-23', 12, 34);
      const nextMidnight = nl.nextEtMidnight(evening);
      assert.equal(nextMidnight, at('2026-12-24', 0, 0));
      assert.equal(nl.etDateKey(nextMidnight), '2026-12-24');
      const label = nl.formatEtDayTimeLabel(nextMidnight);
      assert.match(label, /Thursday, December 24/);
      assert.match(label, /12:00 AM ET/);
      assert.equal(nl.formatEtTimeLabel(evening), '12:34 PM ET');
      assert.equal(nl.formatDateLabel('2026-12-22'), 'Tuesday, December 22, 2026');
    });

    await t.test('bars and movers: day moves come from that date\'s close and ignore tiny moves', () => {
      const bars = nl.seriesToBars({
        timestamps: [
          nl.etWallTimeToMs('2026-12-18', 0, 0) / 1000,
          nl.etWallTimeToMs('2026-12-21', 0, 0) / 1000,
          nl.etWallTimeToMs('2026-12-22', 0, 0) / 1000,
        ],
        closes: [100, 110, 99],
        volumes: [10, 20, 30],
      });
      assert.deepEqual(bars.map((bar) => bar.date), ['2026-12-18', '2026-12-21', '2026-12-22']);
      const move = nl.barMoveOnDate(bars, '2026-12-22');
      assert.equal(move.close, 99);
      assert.equal(move.previousClose, 110);
      assert.equal(move.change, -11);
      assert.ok(Math.abs(move.changePercent - (-10)) < 1e-9);
      assert.equal(nl.barMoveOnDate(bars, '2026-12-23'), null, 'no bar for that date');
      assert.equal(nl.barMoveOnDate(bars, '2026-12-18'), null, 'no earlier bar to compare');
      assert.equal(nl.barMoveOnDate([], '2026-12-22'), null);

      const rows = [
        { symbol: 'UP5', name: 'Up Five', price: 10, changePercent: 5 },
        { symbol: 'UP3', name: 'Up Three', price: 20, changePercent: 3 },
        { symbol: 'FLAT', name: 'Flat Co', price: 30, changePercent: 2.99 },
        { symbol: 'DOWN3', name: 'Down Three', price: 40, changePercent: -3 },
        { symbol: 'DOWN6', name: 'Down Six', price: 50, changePercent: -6 },
        { symbol: 'ZERO', name: 'Zero Co', price: 60, changePercent: 0 },
        { symbol: 'BAD', name: 'Bad Co', price: null, changePercent: 9 },
      ];
      const built = nl.buildMovers(rows);
      assert.deepEqual(built.gainers.map((row) => row.symbol), ['UP5', 'UP3']);
      assert.deepEqual(built.losers.map((row) => row.symbol), ['DOWN6', 'DOWN3']);
      assert.deepEqual(built.scan, { scanned: 6, advancers: 3, decliners: 2 });
      const limited = nl.buildMovers(rows, { minPercent: 2, limit: 1 });
      assert.deepEqual(limited.gainers.map((row) => row.symbol), ['UP5']);
      assert.deepEqual(limited.losers.map((row) => row.symbol), ['DOWN6']);
    });

    await t.test('news selection: the issue date comes first, never stories from after it', () => {
      const at = (dateKey, hour, minute = 0) => nl.etWallTimeToMs(dateKey, hour, minute);
      const items = [
        { title: 'Dec 22 morning', link: 'https://example.com/1', source: 'CNBC', publishedAt: at('2026-12-22', 9, 0) },
        { title: 'Dec 22 close', link: 'https://example.com/2', source: 'CNBC', publishedAt: at('2026-12-22', 16, 30) },
        { title: 'Dec 23 morning', link: 'https://example.com/3', source: 'CNBC', publishedAt: at('2026-12-23', 8, 0) },
        { title: 'Dec 20 story', link: 'https://example.com/4', source: 'MarketWatch', publishedAt: at('2026-12-20', 11, 0) },
      ];
      assert.deepEqual(
        nl.selectNewsForDate(items, '2026-12-22').map((item) => item.title),
        ['Dec 22 close', 'Dec 22 morning']
      );
      // With no stories on the date, the newest stories from the 3 days before the end of that day are used.
      assert.deepEqual(
        nl.selectNewsForDate(items.filter((item) => item.title !== 'Dec 22 morning' && item.title !== 'Dec 22 close'), '2026-12-22').map(
          (item) => item.title
        ),
        ['Dec 20 story']
      );
      // Only stories after the date gives nothing; it never borrows from the future.
      assert.deepEqual(nl.selectNewsForDate([items[2]], '2026-12-22'), []);

      const stockNews = [
        { title: 'Before', link: 'https://example.com/a', source: 'Yahoo Finance', publishedAt: at('2026-12-18', 10, 0) },
        { title: 'On the day', link: 'https://example.com/b', source: 'Yahoo Finance', publishedAt: at('2026-12-22', 10, 30) },
        { title: 'The day after', link: 'https://example.com/c', source: 'Yahoo Finance', publishedAt: at('2026-12-23', 9, 0) },
        { title: 'Too old', link: 'https://example.com/d', source: 'Yahoo Finance', publishedAt: at('2026-12-01', 10, 0) },
      ];
      assert.deepEqual(
        nl.selectPersonalNews(stockNews, { dateKey: '2026-12-22' }).map((item) => item.title),
        ['On the day']
      );
      assert.deepEqual(
        nl.selectPersonalNews(stockNews.filter((item) => item.title !== 'On the day'), { dateKey: '2026-12-22' }).map((item) => item.title),
        ['Before'],
        'one recent story from the 14 days before the date'
      );
      assert.deepEqual(
        nl.selectPersonalNews(stockNews.filter((item) => item.title !== 'On the day' && item.title !== 'Before'), { dateKey: '2026-12-22' }),
        [],
        'nothing from the future and nothing older than 14 days'
      );
      const latest = nl.selectPersonalNews(stockNews, { dateKey: null, now: at('2026-12-23', 12, 0) });
      assert.deepEqual(latest.map((item) => item.title), ['The day after', 'On the day']);
    });

    await t.test('summary uses only the numbers given and names missing parts', () => {
      const indices = [
        { label: 'S&P 500', value: 7318.07, changePercent: 0.52 },
        { label: 'Nasdaq', value: 24745.98, changePercent: -0.41 },
        { label: 'Dow Jones', value: 49781.23, changePercent: 0.18 },
      ];
      const sectors = [
        { label: 'Energy', changePercent: 1.5 },
        { label: 'Financials', changePercent: 0.6 },
        { label: 'Technology', changePercent: -2.1 },
      ];
      const summary = nl.buildMarketSummary({
        indices,
        sectors,
        gainers: [{ symbol: 'NVDA', name: 'Nvidia', changePercent: 5.8 }],
        losers: [{ symbol: 'TSLA', name: 'Tesla', changePercent: -5.3 }],
        scan: { scanned: 146, advancers: 80, decliners: 65 },
        dateLabel: 'Tuesday, December 22, 2026',
      });
      assert.match(
        summary,
        /^On Tuesday, December 22, 2026, the S&P 500 rose 0\.52% to 7,318\.07, the Nasdaq fell 0\.41% to 24,745\.98, and the Dow Jones rose 0\.18% to 49,781\.23\./
      );
      assert.match(summary, /Of the 3 sector funds with data, 2 rose and 1 fell\. Energy was the strongest at \+1\.50% and Technology was the weakest at -2\.10%\./);
      assert.match(summary, /In our 146-stock scan, 80 stocks rose and 65 fell\./);
      assert.match(summary, /the biggest gainer was Nvidia \(NVDA\) at \+5\.80% and the biggest loser was Tesla \(TSLA\) at -5\.30%\./);

      const live = nl.buildMarketSummary({
        indices,
        sectors,
        gainers: [],
        losers: [],
        scan: { scanned: 10, advancers: 5, decliners: 5 },
        dateLabel: 'Wednesday, December 23, 2026',
        timeLabel: '12:34 PM ET',
        live: true,
      });
      assert.match(live, /^As of 12:34 PM ET on Wednesday, December 23, 2026, the S&P 500 was up 0\.52% at 7,318\.07, the Nasdaq was down 0\.41% at 24,745\.98, and the Dow Jones was up 0\.18% at 49,781\.23\./);
      assert.match(live, /No stock in the scan moved 3% or more\./);

      const empty = nl.buildMarketSummary({ dateLabel: 'Tuesday, December 22, 2026' });
      assert.match(empty, /Index data was not available for Tuesday, December 22, 2026\./);
      assert.match(empty, /Sector data was not available for this session\./);
      assert.match(empty, /Mover data was not available for this session\./);
    });

    await t.test('personal tickers: portfolio first, then watchlists, with no duplicates', () => {
      const collected = nl.collectPersonalSymbols({
        portfolio: [{ symbol: 'COST' }, { symbol: 'aapl' }],
        watchlists: [{ symbols: ['AAPL', 'MSFT'] }, { symbols: ['NVDA', 'MSFT'] }],
      });
      assert.deepEqual(collected.symbols, ['COST', 'AAPL', 'MSFT', 'NVDA']);
      assert.deepEqual(collected.sourcesBySymbol.get('COST'), ['portfolio']);
      assert.deepEqual(collected.sourcesBySymbol.get('AAPL'), ['portfolio', 'watchlist']);
      assert.deepEqual(collected.sourcesBySymbol.get('MSFT'), ['watchlist']);
      assert.equal(collected.portfolioCount, 2);
      assert.equal(collected.watchlistCount, 3);
      assert.equal(collected.totalFound, 4);
      assert.equal(collected.truncated, false);

      const limited = nl.collectPersonalSymbols(
        { portfolio: [{ symbol: 'COST' }], watchlists: [{ symbols: ['AAPL', 'MSFT'] }] },
        { limit: 2 }
      );
      assert.deepEqual(limited.symbols, ['COST', 'AAPL']);
      assert.equal(limited.truncated, true);
      assert.equal(limited.totalFound, 3);

      const empty = nl.collectPersonalSymbols({});
      assert.deepEqual(empty.symbols, []);
      assert.equal(empty.totalFound, 0);
    });

    await t.test('streamer mode hides portfolio-only stocks in saved issues', () => {
      const issue = {
        personal: {
          scope: 'personal',
          portfolioCount: 2,
          symbols: [
            { symbol: 'COST', sources: ['portfolio'] },
            { symbol: 'AAPL', sources: ['portfolio', 'watchlist'] },
            { symbol: 'MSFT', sources: ['watchlist'] },
          ],
        },
      };
      const hidden = nl.redactIssueForStreamer(issue, true);
      assert.deepEqual(hidden.personal.symbols.map((item) => item.symbol), ['AAPL', 'MSFT']);
      assert.deepEqual(hidden.personal.symbols[0].sources, ['watchlist']);
      assert.equal(hidden.personal.portfolioCount, 0);
      assert.equal(hidden.personal.scope, 'personal');
      assert.equal(nl.redactIssueForStreamer(issue, false), issue);

      const onlyPortfolio = {
        personal: { scope: 'personal', portfolioCount: 1, symbols: [{ symbol: 'COST', sources: ['portfolio'] }] },
      };
      const general = nl.redactIssueForStreamer(onlyPortfolio, true);
      assert.equal(general.personal.scope, 'general');
      assert.deepEqual(general.personal.symbols, []);
      assert.match(general.personal.note, /Streamer mode is on/);
    });

    await t.test('daily API: users with tickers get a personal issue, users without tickers get the general one', async () => {
      const anonymous = await request('GET', '/api/newsletters');
      assert.equal(anonymous.status, 401);
      assert.equal(anonymous.data.error, 'Sign in to continue.');

      const regA = await request('POST', '/api/auth/register', {
        body: { email: 'newsletter-a@example.com', password: 'Newsletter-A-123' },
      });
      assert.equal(regA.status, 201, regA.text);
      userA = { id: regA.data.user.id, cookie: sessionCookie(regA) };
      const regB = await request('POST', '/api/auth/register', {
        body: { email: 'newsletter-b@example.com', password: 'Newsletter-B-123' },
      });
      assert.equal(regB.status, 201, regB.text);
      userB = { id: regB.data.user.id, cookie: sessionCookie(regB) };

      // User A has one portfolio stock. The rest come from the default watchlist.
      const added = await request('POST', '/api/portfolio', {
        cookie: userA.cookie,
        body: { symbol: 'COST', quantity: 3, buyPrice: 400, buyDate: '2026-12-01' },
      });
      assert.equal(added.status, 201, added.text);

      // User B empties the watchlist and has no portfolio holdings.
      const lists = await request('GET', '/api/watchlists', { cookie: userB.cookie });
      assert.equal(lists.status, 200, lists.text);
      const symbolsB = lists.data.watchlists[0].symbols;
      assert.ok(symbolsB.length > 0);
      for (const symbol of symbolsB) {
        const removed = await request('DELETE', `/api/watchlist/${encodeURIComponent(symbol)}`, { cookie: userB.cookie });
        assert.equal(removed.status, 200, removed.text);
      }

      const expectedDate = nl.latestCompletedTradingDate(Date.now());
      const resA = await request('GET', '/api/newsletters', { cookie: userA.cookie });
      assert.equal(resA.status, 200, resA.text);
      const stateA = resA.data;
      const issueA = stateA.latestDaily;
      const dateLabel = nl.formatDateLabel(expectedDate);

      assert.equal(stateA.latestDailyId, `daily-${expectedDate}`);
      assert.equal(stateA.dailyDate, expectedDate);
      assert.equal(stateA.dailyIsToday, expectedDate === stateA.todayDate);
      assert.equal(stateA.refreshMs, nl.NEWSLETTER_REFRESH_MS);
      assert.equal(stateA.issues[0].id, `daily-${expectedDate}`);
      assert.equal(stateA.latest.id, issueA.id, 'with no extra issue the daily issue is the newest');
      assert.equal(stateA.email.enabled, false);
      assert.match(stateA.email.note, /app/);

      assert.equal(issueA.kind, 'daily');
      assert.equal(issueA.title, 'Market Pulse Daily');
      assert.equal(issueA.date, expectedDate);
      assert.equal(issueA.dateLabel, dateLabel);
      assert.equal(issueA.asOfLabel, `At the close on ${dateLabel}`);
      assert.equal(issueA.market.mode, 'daily');
      assert.equal(issueA.personal.scope, 'personal');
      assert.deepEqual(
        issueA.personal.symbols.map((item) => item.symbol),
        ['COST', 'AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'SPY', 'BTC-USD']
      );

      const cost = issueA.personal.symbols[0];
      assert.equal(cost.name, 'COST Test Corp');
      assert.deepEqual(cost.sources, ['portfolio']);
      const costMove = mockBarMove('COST', expectedDate);
      assert.equal(cost.price, costMove.close);
      assert.equal(cost.previousClose, costMove.previousClose);
      assert.equal(cost.changePercent, costMove.changePercent);
      assert.equal(cost.source, 'CNBC');
      assert.equal(cost.note, null);
      assert.ok(cost.news.length >= 1);
      assert.equal(cost.news[0].title, `COST test headline for ${expectedDate}`);
      assert.equal(nl.etDateKey(cost.news[0].publishedAt), expectedDate);

      const aapl = issueA.personal.symbols.find((item) => item.symbol === 'AAPL');
      assert.deepEqual(aapl.sources, ['watchlist']);
      assert.equal(aapl.changePercent, 4.2);
      assert.equal(aapl.price, mockClose('AAPL', expectedDate));
      assert.ok(aapl.news.some((item) => item.title === `AAPL test headline for ${expectedDate}`));
      const btc = issueA.personal.symbols.find((item) => item.symbol === 'BTC-USD');
      assert.equal(btc.price, mockClose('BTC-USD', expectedDate));

      // The market part is real day-close data, not live prices.
      assert.deepEqual(issueA.market.indices.map((item) => item.label), ['S&P 500', 'Nasdaq', 'Dow Jones']);
      assert.equal(issueA.market.indices[0].value, mockClose('^GSPC', expectedDate));
      assert.equal(issueA.market.indices[0].changePercent, 0.52);
      assert.equal(issueA.market.indices[1].changePercent, -0.41);
      assert.equal(issueA.market.sectors.length, 11);
      assert.equal(issueA.market.sectors[0].symbol, 'XLE');
      assert.equal(issueA.market.sectors[0].changePercent, 1.5);
      assert.equal(issueA.market.sectors[issueA.market.sectors.length - 1].symbol, 'XLK');
      assert.equal(issueA.market.sectors[issueA.market.sectors.length - 1].changePercent, -2.1);
      assert.deepEqual(issueA.market.gainers.map((item) => item.symbol), ['NVDA', 'AAPL', 'META']);
      assert.deepEqual(issueA.market.losers.map((item) => item.symbol), ['TSLA', 'GOOGL', 'MSFT']);
      assert.equal(issueA.market.gainers[0].name, 'NVDA Test Corp');
      assert.equal(issueA.market.gainers[0].price, mockClose('NVDA', expectedDate));
      assert.equal(issueA.market.gainers[0].changePercent, 5.8);
      assert.equal(issueA.market.losers[0].changePercent, -5.3);
      assert.equal(issueA.market.universeSize, undefined);
      assert.equal(issueA.market.scan.universeSize, nl.MOVERS_UNIVERSE.length);
      assert.equal(issueA.market.scan.scanned, nl.MOVERS_UNIVERSE.length);
      assert.ok(issueA.market.scan.advancers > 0 && issueA.market.scan.decliners > 0);
      assert.equal(issueA.market.moverMinPercent, 3);
      assert.deepEqual(issueA.market.missing, []);
      assert.match(issueA.market.summary, /S&P 500 rose 0\.52%/);
      assert.match(issueA.market.summary, /NVDA Test Corp \(NVDA\)/);
      assert.match(issueA.market.summary, /TSLA Test Corp \(TSLA\) at -5\.30%/);
      assert.ok(issueA.market.news.some((item) => item.title === `Market wrap for ${expectedDate}`));
      for (const item of issueA.market.news) {
        assert.equal(nl.etDateKey(item.publishedAt), expectedDate, 'daily news stays on the issue date');
      }
      assert.ok(issueA.market.notes.some((note) => note.includes('SPDR sector funds')));
      assert.match(issueA.disclaimer, /not financial advice/i);

      // Each day's issue and each user's issue are stored in DATA_DIR.
      const generalFile = path.join(dataDir, 'newsletters', 'daily', `${expectedDate}.json`);
      const userAFile = path.join(dataDir, 'newsletters', 'users', `${userA.id}.json`);
      assert.ok(fs.existsSync(generalFile), 'general daily issue is stored');
      assert.ok(fs.existsSync(userAFile), 'user issue is stored');
      const storedGeneral = JSON.parse(fs.readFileSync(generalFile, 'utf8'));
      const storedA = JSON.parse(fs.readFileSync(userAFile, 'utf8'));
      assert.equal(storedGeneral.date, expectedDate);
      assert.deepEqual(storedGeneral.market.gainers.map((item) => item.symbol), ['NVDA', 'AAPL', 'META']);
      assert.ok(storedA.issues.some((issue) => issue.id === `daily-${expectedDate}`));
      assert.equal(storedA.issues[0].personal.scope, 'personal');

      // The extra issue is still free today.
      assert.equal(stateA.extra.usedToday, false);
      assert.equal(stateA.extra.createdIssueId, null);
      assert.equal(stateA.extra.availableAt, nl.nextEtMidnight(stateA.serverTime));
      assert.match(stateA.extra.availableLabel, /12:00 AM ET/);

      // User B has no tickers, so gets the general issue with the same market part.
      const resB = await request('GET', '/api/newsletters', { cookie: userB.cookie });
      assert.equal(resB.status, 200, resB.text);
      const stateB = resB.data;
      const issueB = stateB.latestDaily;
      assert.equal(issueB.id, issueA.id);
      assert.equal(issueB.personal.scope, 'general');
      assert.deepEqual(issueB.personal.symbols, []);
      assert.match(issueB.personal.note, /portfolio and watchlist are empty/);
      assert.deepEqual(issueB.market, issueA.market);
      assert.notDeepEqual(issueB.personal, issueA.personal);
      assert.equal(JSON.stringify(issueB.personal).includes('COST'), false);
      assert.equal(stateB.issues[0].scope, 'general');
      assert.equal(stateB.issues[0].symbolCount, 0);

      // A second read is served from the saved issue, not rebuilt.
      const before = hits.length;
      const again = await request('GET', '/api/newsletters', { cookie: userA.cookie });
      assert.equal(again.status, 200, again.text);
      assert.deepEqual(again.data.latestDaily, issueA);
      const newHits = hits.slice(before);
      assert.equal(newHits.some((url) => url.includes('/1M.json')), false, 'no market data requests on a saved issue');
    });

    await t.test('extra issue: live data, one per day, separate from the daily issue, and hidden across accounts', async () => {
      const res = await request('POST', '/api/newsletters/extra', { cookie: userA.cookie });
      assert.equal(res.status, 201, res.text);
      const state = res.data;
      const today = nl.etDateKey(state.serverTime);
      const extraId = state.createdIssueId;
      assert.equal(extraId, `extra-${today}-${state.latest.createdAt}`);
      assert.equal(state.latest.id, extraId, 'the new extra issue is the newest');
      assert.equal(state.latest.kind, 'extra');
      assert.equal(state.latest.title, 'Market Pulse Extra');
      assert.equal(state.latest.date, today);
      assert.equal(state.latest.market.mode, 'extra');
      assert.match(state.latest.market.summary, /^As of \d{1,2}:\d{2} [AP]M ET on /);
      assert.match(state.latest.asOfLabel, /^Latest prices as of \d{1,2}:\d{2} [AP]M ET on /);

      // Live prices come from the quote feed, not from the day-close bars.
      const aapl = state.latest.personal.symbols.find((item) => item.symbol === 'AAPL');
      const liveAapl = mockLiveQuote('AAPL');
      assert.equal(aapl.price, liveAapl.price);
      assert.equal(aapl.changePercent, 4.2);
      assert.equal(state.latest.market.indices[0].value, mockLiveQuote('^GSPC').price);
      assert.equal(state.latest.market.indices[0].changePercent, 0.52);
      assert.match(state.latest.market.summary, /S&P 500 was up 0\.52% at /);
      assert.deepEqual(state.latest.market.gainers.map((item) => item.symbol), ['NVDA', 'AAPL', 'META']);
      assert.ok(state.latest.market.news.some((item) => item.title === 'Latest market headline'));
      assert.ok(aapl.news.length >= 1);
      assert.equal(state.latest.personal.scope, 'personal');
      assert.equal(state.latest.personal.symbols[0].symbol, 'COST');

      // The state reports the extra as used today and says when it is free again.
      assert.equal(state.extra.usedToday, true);
      assert.equal(state.extra.createdIssueId, extraId);
      assert.match(state.extra.createdLabel, /\d{1,2}:\d{2} [AP]M ET/);
      assert.equal(state.extra.availableAt, nl.nextEtMidnight(state.serverTime));
      assert.match(state.extra.availableLabel, /12:00 AM ET/);
      assert.equal(state.latestDailyId, `daily-${nl.latestCompletedTradingDate(state.serverTime)}`, 'the daily issue is still its own issue');
      assert.ok(state.issues.some((item) => item.id === extraId && item.kind === 'extra'));
      assert.ok(state.issues.some((item) => item.id === state.latestDailyId && item.kind === 'daily'));

      // A second create on the same day is refused and says when it is available again.
      const second = await request('POST', '/api/newsletters/extra', { cookie: userA.cookie });
      assert.equal(second.status, 409, second.text);
      assert.match(second.data.error, /used for today/);
      assert.match(second.data.error, /12:00 AM ET/);

      // The extra issue is saved in DATA_DIR and can be opened again.
      const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'newsletters', 'users', `${userA.id}.json`), 'utf8'));
      assert.equal(stored.extraDate, today);
      assert.ok(stored.issues.some((issue) => issue.id === extraId));
      const fetched = await request('GET', `/api/newsletters/issues/${encodeURIComponent(extraId)}`, { cookie: userA.cookie });
      assert.equal(fetched.status, 200, fetched.text);
      assert.equal(fetched.data.issue.id, extraId);
      assert.equal(fetched.data.issue.kind, 'extra');
      const missing = await request('GET', `/api/newsletters/issues/${encodeURIComponent('extra-nope')}`, { cookie: userA.cookie });
      assert.equal(missing.status, 404);
      const crossAccount = await request('GET', `/api/newsletters/issues/${encodeURIComponent(extraId)}`, { cookie: userB.cookie });
      assert.equal(crossAccount.status, 404, 'another account cannot open this issue');

      // A daily issue of another date is also reachable by id for the same account.
      const older = await request('GET', `/api/newsletters/issues/${encodeURIComponent(state.latestDailyId)}`, { cookie: userA.cookie });
      assert.equal(older.status, 200, older.text);
      assert.equal(older.data.issue.id, state.latestDailyId);
    });

    await t.test('streamer mode hides portfolio stocks in the API responses until it is turned off', async () => {
      const on = await request('PUT', '/api/settings', { cookie: userA.cookie, body: { streamerMode: true } });
      assert.equal(on.status, 200, on.text);
      const res = await request('GET', '/api/newsletters', { cookie: userA.cookie });
      assert.equal(res.status, 200, res.text);
      const hiddenDaily = res.data.latestDaily;
      assert.equal(hiddenDaily.personal.symbols.some((item) => item.symbol === 'COST'), false, 'portfolio-only stock is hidden');
      const aapl = hiddenDaily.personal.symbols.find((item) => item.symbol === 'AAPL');
      assert.deepEqual(aapl.sources, ['watchlist']);
      assert.equal(hiddenDaily.personal.portfolioCount, 0);
      assert.ok(hiddenDaily.personal.symbols.some((item) => item.symbol === 'MSFT'));
      const extra = res.data.issues.find((item) => item.kind === 'extra');
      if (extra) {
        const one = await request('GET', `/api/newsletters/issues/${encodeURIComponent(extra.id)}`, { cookie: userA.cookie });
        assert.equal(one.status, 200);
        assert.equal(one.data.issue.personal.symbols.some((item) => item.symbol === 'COST'), false);
      }

      const off = await request('PUT', '/api/settings', { cookie: userA.cookie, body: { streamerMode: false } });
      assert.equal(off.status, 200, off.text);
      const restored = await request('GET', '/api/newsletters', { cookie: userA.cookie });
      assert.equal(restored.status, 200);
      assert.equal(restored.data.latestDaily.personal.symbols[0].symbol, 'COST');
      assert.deepEqual(restored.data.latestDaily.personal.symbols[0].sources, ['portfolio']);
    });

    await t.test('after the close the daily issue moves to today\'s date, and the scheduler writes it for every user', async () => {
      const regC = await request('POST', '/api/auth/register', {
        body: { email: 'newsletter-c@example.com', password: 'Newsletter-C-123' },
      });
      assert.equal(regC.status, 201, regC.text);
      userC = { id: regC.data.user.id, cookie: sessionCookie(regC) };

      // Five minutes after the close the closing data is not ready yet, so the newest issue is still yesterday's.
      const justAfterClose = nl.etWallTimeToMs('2026-12-23', 16, 5);
      const early = await nl.getNewsletterState(userC.id, { now: justAfterClose });
      assert.equal(early.latestDaily.date, '2026-12-22');
      assert.equal(early.dailyIsToday, false);

      // Once the closing data settles, the scheduler creates the December 23 issue for each user.
      const afterClose = nl.etWallTimeToMs('2026-12-23', 16, 30);
      const result = await nl.runNewsletterScheduler({ now: afterClose });
      assert.equal(result.skipped, false);
      assert.equal(result.date, '2026-12-23');
      assert.ok(result.usersUpdated >= 1, `expected at least one new user issue, got ${result.usersUpdated}`);
      for (const user of [userA, userB, userC]) {
        const doc = JSON.parse(fs.readFileSync(path.join(dataDir, 'newsletters', 'users', `${user.id}.json`), 'utf8'));
        assert.ok(doc.issues.some((issue) => issue.id === 'daily-2026-12-23'), `${user.id} has the new daily issue`);
      }

      const stateC = await nl.getNewsletterState(userC.id, { now: afterClose });
      assert.equal(stateC.latestDailyId, 'daily-2026-12-23');
      assert.equal(stateC.latestDaily.date, '2026-12-23');
      assert.equal(stateC.dailyIsToday, true);
      assert.equal(stateC.latestDaily.personal.scope, 'personal', 'the scheduler kept a watchlist stock');
      assert.equal(stateC.latestDaily.personal.symbols.some((item) => item.symbol === 'AAPL'), true);

      const issue = stateC.latestDaily;
      assert.equal(issue.dateLabel, 'Wednesday, December 23, 2026');
      assert.equal(issue.market.indices[0].value, mockClose('^GSPC', '2026-12-23'));
      assert.equal(issue.market.indices[0].changePercent, 0.52);
      assert.equal(issue.personal.symbols.find((item) => item.symbol === 'AAPL').price, mockClose('AAPL', '2026-12-23'));
      assert.ok(issue.market.news.length > 0);
      for (const item of issue.market.news) {
        assert.equal(nl.etDateKey(item.publishedAt), '2026-12-23', 'the new issue uses December 23 headlines');
      }
      // 2026-12-22 stays in the past issues list with its own older numbers.
      const past = await nl.getNewsletterIssue(userC.id, 'daily-2026-12-22', { now: afterClose });
      assert.equal(past.market.indices[0].value, mockClose('^GSPC', '2026-12-22'));
      assert.equal(stateC.issues.filter((item) => item.kind === 'daily').length >= 2, true);

      // User A's December 23 issue is personal; user B's is the general version.
      const aDay = await nl.getNewsletterIssue(userA.id, 'daily-2026-12-23', { now: afterClose });
      const bDay = await nl.getNewsletterIssue(userB.id, 'daily-2026-12-23', { now: afterClose });
      assert.equal(aDay.personal.scope, 'personal');
      assert.equal(aDay.personal.symbols[0].symbol, 'COST');
      assert.equal(bDay.personal.scope, 'general');
      assert.deepEqual(bDay.personal.symbols, []);

      // The scheduler run again does not duplicate anything.
      const again = await nl.runNewsletterScheduler({ now: afterClose });
      assert.equal(again.date, '2026-12-23');
      assert.equal(again.usersUpdated, 0);

      // A new calendar day resets the extra issue button for every user.
      const dec23Evening = nl.etWallTimeToMs('2026-12-23', 17, 0);
      const extraOne = await nl.createExtraIssue(userC.id, { now: dec23Evening });
      assert.equal(extraOne.kind, 'extra');
      assert.equal(extraOne.date, '2026-12-23');
      await assert.rejects(
        () => nl.createExtraIssue(userC.id, { now: dec23Evening }),
        (err) => err.status === 409 && /used for today/.test(err.message)
      );

      const dec24Morning = nl.etWallTimeToMs('2026-12-24', 10, 0);
      const extraTwo = await nl.createExtraIssue(userC.id, { now: dec24Morning });
      assert.equal(extraTwo.kind, 'extra');
      assert.equal(extraTwo.date, '2026-12-24');
      assert.equal(extraTwo.id, `extra-2026-12-24-${dec24Morning}`);
      await assert.rejects(
        () => nl.createExtraIssue(userC.id, { now: dec24Morning }),
        (err) => err.status === 409 && /Friday, December 25 at 12:00 AM ET/.test(err.message)
      );
      const stateNextDay = await nl.getNewsletterState(userC.id, { now: nl.etWallTimeToMs('2026-12-24', 10, 30) });
      assert.equal(stateNextDay.todayDate, '2026-12-24');
      assert.equal(stateNextDay.latestDaily.date, '2026-12-23', 'before the December 24 early close the daily issue is still the 23rd');
      assert.equal(stateNextDay.dailyIsToday, false);
      assert.equal(stateNextDay.extra.usedToday, true);
      assert.equal(stateNextDay.extra.createdIssueId, extraTwo.id);
      assert.match(stateNextDay.extra.availableLabel, /Friday, December 25 at 12:00 AM ET/);
    });
  } finally {
    server.close();
    globalThis.fetch = originalFetch;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
