import { cached } from './cache.js';
import { getJson } from './http.js';
import { discoveryDirectoryEntries } from './discovery.js';
import {
  MAX_CANDLES,
  applyLatestQuote,
  capCandles,
  resampleIntoSubBuckets,
  tailTimeframeConfig,
} from './candles.js';
import {
  getCnbcBatchQuotes,
  getCnbcFallbackCandles,
  getCnbcFallbackChart,
  getCnbcFallbackDaily,
  getCnbcFallbackFundamentals,
  getCnbcFallbackQuote,
  isCryptoSymbol,
} from './cnbc.js';

const HOST_1 = 'https://query1.finance.yahoo.com';
const HOST_2 = 'https://query2.finance.yahoo.com';
const DAY_MS = 24 * 60 * 60 * 1000;

const NULL_FUNDAMENTALS = {
  marketCap: null,
  sharesOutstanding: null,
  sharesAsOf: null,
  peRatio: null,
  peBasis: null,
  peAsOf: null,
};

export const INDICES = [
  { symbol: '^GSPC', label: 'S&P 500' },
  { symbol: '^IXIC', label: 'Nasdaq' },
  { symbol: '^DJI', label: 'Dow Jones' },
];

export const RANGE_CONFIG = {
  '1d': { range: '1d', interval: '5m', ttl: 4000 },
  '5d': { range: '5d', interval: '30m', ttl: 15000 },
  '1m': { range: '1mo', interval: '1d', ttl: 120000 },
  '6m': { range: '6mo', interval: '1d', ttl: 300000 },
  '1y': { range: '1y', interval: '1d', ttl: 300000 },
};

// Candles for the Charts tab: 1D, 1W, 1M ranges plus intraday 5m, 15m, 1h, 1min and 10s candles.
// Yahoo has no native 10-second bars, so the 10s series is built from recent 1-minute bars.
export const CANDLE_CONFIG = {
  '1d': { range: '1d', interval: '5m', ttl: 4000, intraday: true },
  '1w': { range: '5d', interval: '30m', ttl: 15000, intraday: true },
  '1m': { range: '1mo', interval: '1d', ttl: 120000, intraday: false },
  '5m': { range: '5d', interval: '5m', ttl: 15000, intraday: true },
  '15m': { range: '5d', interval: '15m', ttl: 30000, intraday: true },
  '1h': { range: '1mo', interval: '60m', ttl: 60000, intraday: true },
  '1min': { range: '1d', interval: '1m', ttl: 30000, intraday: true, outputInterval: '1m' },
  '10s': {
    range: '1d',
    interval: '1m',
    ttl: 30000,
    intraday: true,
    outputInterval: '10s',
    resampleSeconds: 10,
    note: '10-second candles are built from 1-minute bars, not native 10-second data.',
  },
};

// Small built-in directory used when Yahoo search is rate-limited.
const LOCAL_DIRECTORY = [
  { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'TSLA', name: 'Tesla, Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'AMZN', name: 'Amazon.com, Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'META', name: 'Meta Platforms, Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', type: 'ETF', exchange: 'NYSE Arca' },
  { symbol: 'QQQ', name: 'Invesco QQQ Trust', type: 'ETF', exchange: 'NASDAQ' },
  { symbol: 'DIA', name: 'SPDR Dow Jones Industrial Average ETF Trust', type: 'ETF', exchange: 'NYSE Arca' },
  { symbol: 'IWM', name: 'iShares Russell 2000 ETF', type: 'ETF', exchange: 'NYSE Arca' },
  { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', type: 'ETF', exchange: 'NYSE Arca' },
  { symbol: 'BTC-USD', name: 'Bitcoin USD', type: 'CRYPTOCURRENCY', exchange: 'Crypto' },
  { symbol: 'ETH-USD', name: 'Ethereum USD', type: 'CRYPTOCURRENCY', exchange: 'Crypto' },
  { symbol: 'AMD', name: 'Advanced Micro Devices, Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'NFLX', name: 'Netflix, Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'JPM', name: 'JPMorgan Chase & Co.', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'V', name: 'Visa Inc.', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'WMT', name: 'Walmart Inc.', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'DIS', name: 'The Walt Disney Company', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'KO', name: 'The Coca-Cola Company', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'PEP', name: 'PepsiCo, Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'COST', name: 'Costco Wholesale Corporation', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'TSM', name: 'Taiwan Semiconductor Manufacturing Company', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'PLTR', name: 'Palantir Technologies Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'INTC', name: 'Intel Corporation', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'ORCL', name: 'Oracle Corporation', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'CRM', name: 'Salesforce, Inc.', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'ADBE', name: 'Adobe Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'UBER', name: 'Uber Technologies, Inc.', type: 'EQUITY', exchange: 'NYSE' },
  { symbol: 'COIN', name: 'Coinbase Global, Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: 'MSTR', name: 'Strategy Inc.', type: 'EQUITY', exchange: 'NASDAQ' },
  { symbol: '^GSPC', name: 'S&P 500 Index', type: 'INDEX', exchange: 'INDEX' },
  { symbol: '^IXIC', name: 'NASDAQ Composite', type: 'INDEX', exchange: 'NASDAQ' },
  { symbol: '^DJI', name: 'Dow Jones Industrial Average', type: 'INDEX', exchange: 'NYSE' },
  // Leveraged, inverse and factor funds from the Browse list, with their plain labels.
  ...discoveryDirectoryEntries(),
];

const TYPE_LABELS = {
  EQUITY: 'Stock',
  ETF: 'ETF',
  CRYPTOCURRENCY: 'Crypto',
  INDEX: 'Index',
  MUTUALFUND: 'Fund',
};

// ---------------------------------------------------------------------------
// Yahoo request queue + rate-limit cooldown.
// Bursts of parallel calls trigger HTTP 429 from Yahoo, so calls are throttled,
// and after a 429 Yahoo is paused while the CNBC fallback serves requests.
// ---------------------------------------------------------------------------
const YAHOO_MAX_CONCURRENT = 2;
const YAHOO_MIN_GAP_MS = 150;
let activeYahoo = 0;
let lastYahooStart = 0;
let yahooCooldownUntil = 0;
let yahooStrikes = 0;
const yahooWaiters = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cooldownError() {
  const err = new Error('Yahoo Finance is paused after a rate limit.');
  err.code = 'YAHOO_COOLDOWN';
  return err;
}

function wakeNextYahooWaiter() {
  const next = yahooWaiters.shift();
  if (next) next();
}

async function acquireYahooSlot() {
  for (;;) {
    if (Date.now() < yahooCooldownUntil) {
      // Pass the wake-up along so every queued caller exits instead of waiting forever.
      wakeNextYahooWaiter();
      throw cooldownError();
    }
    if (activeYahoo < YAHOO_MAX_CONCURRENT) {
      activeYahoo += 1;
      const wait = lastYahooStart + YAHOO_MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      if (Date.now() < yahooCooldownUntil) {
        activeYahoo = Math.max(0, activeYahoo - 1);
        wakeNextYahooWaiter();
        throw cooldownError();
      }
      lastYahooStart = Date.now();
      return;
    }
    await new Promise((resolve) => yahooWaiters.push(resolve));
  }
}

function releaseYahooSlot() {
  activeYahoo = Math.max(0, activeYahoo - 1);
  wakeNextYahooWaiter();
}

function noteYahooRateLimit() {
  yahooStrikes = Math.min(yahooStrikes + 1, 4);
  const cooldownMs = Math.min(90000, 20000 * 2 ** (yahooStrikes - 1));
  yahooCooldownUntil = Date.now() + cooldownMs;
  // Release every queued waiter now; they re-check the cooldown and fail fast.
  while (yahooWaiters.length) wakeNextYahooWaiter();
  console.warn(
    `[yahoo] Rate limited (HTTP 429). Pausing Yahoo calls for ${Math.round(cooldownMs / 1000)}s; CNBC fallback is active.`
  );
}

function noteYahooSuccess() {
  yahooStrikes = 0;
  yahooCooldownUntil = 0;
}

export function isYahooCoolingDown() {
  return Date.now() < yahooCooldownUntil;
}

function isQuietYahooError(err) {
  return err?.code === 'YAHOO_COOLDOWN' || err?.code === 'YAHOO_RATE_LIMITED' || err?.status === 429;
}

async function yahooGet(pathname, params, { hosts = [HOST_1, HOST_2] } = {}) {
  await acquireYahooSlot();
  try {
    let lastError = null;
    const query = new URLSearchParams(params).toString();
    for (const host of hosts) {
      if (Date.now() < yahooCooldownUntil) throw cooldownError();
      try {
        const json = await getJson(`${host}${pathname}${query ? `?${query}` : ''}`);
        noteYahooSuccess();
        return json;
      } catch (err) {
        lastError = err;
        if (err.status === 429) {
          noteYahooRateLimit();
          const wrapped = new Error('Yahoo Finance rate limited the request (HTTP 429).');
          wrapped.code = 'YAHOO_RATE_LIMITED';
          wrapped.status = 429;
          throw wrapped;
        }
        if (err.status === 400 || err.status === 404) break;
      }
    }
    throw lastError || new Error('Yahoo Finance request failed');
  } finally {
    releaseYahooSlot();
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
export function normalizeSymbol(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toUpperCase();
  if (!/^[A-Z0-9^][A-Z0-9.\-=^]{0,18}$/.test(value)) return null;
  return value;
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function averageLast(values, count) {
  if (!Array.isArray(values)) return null;
  const slice = values.slice(-count).filter((value) => Number.isFinite(value));
  if (!slice.length) return null;
  return slice.reduce((sum, value) => sum + value, 0) / slice.length;
}

function parseYahooChart(json, requestedSymbol) {
  const result = json?.chart?.result?.[0];
  if (!result) {
    const err = new Error(json?.chart?.error?.description || `No chart data for ${requestedSymbol}`);
    err.code = 'YAHOO_NOT_FOUND';
    throw err;
  }
  const meta = result.meta || {};
  const timestampsRaw = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = result.indicators?.quote?.[0] || {};
  const timestamps = [];
  const closes = [];
  const highs = [];
  const lows = [];
  const opens = [];
  const volumes = [];

  for (let i = 0; i < timestampsRaw.length; i += 1) {
    const close = quote.close?.[i];
    if (!Number.isFinite(close)) continue;
    timestamps.push(timestampsRaw[i]);
    closes.push(close);
    highs.push(Number.isFinite(quote.high?.[i]) ? quote.high[i] : close);
    lows.push(Number.isFinite(quote.low?.[i]) ? quote.low[i] : close);
    opens.push(Number.isFinite(quote.open?.[i]) ? quote.open[i] : close);
    volumes.push(Number.isFinite(quote.volume?.[i]) ? quote.volume[i] : 0);
  }

  if (!closes.length) {
    const err = new Error(`No price history found for ${requestedSymbol}`);
    err.code = 'YAHOO_NOT_FOUND';
    throw err;
  }

  return {
    meta: { ...meta, symbol: meta.symbol || requestedSymbol },
    timestamps,
    closes,
    highs,
    lows,
    opens,
    volumes,
  };
}

function fetchYahooRaw(symbol, range, interval, ttlMs) {
  return cached(
    `yraw:${symbol}:${range}:${interval}`,
    ttlMs,
    async () => {
      const json = await yahooGet(`/v8/finance/chart/${encodeURIComponent(symbol)}`, {
        range,
        interval,
        includePrePost: 'false',
        events: 'div,split',
      });
      return parseYahooChart(json, symbol);
    },
    { staleMs: 0, label: `Yahoo chart ${symbol} ${range}/${interval}` }
  );
}

function deriveYahooMarketState(meta) {
  if (String(meta.instrumentType || '').toUpperCase() === 'CRYPTOCURRENCY') return '24/7';
  const now = Math.floor(Date.now() / 1000);
  const period = meta.currentTradingPeriod;
  const regular = period?.regular;
  if (regular?.start && regular?.end) {
    if (now >= regular.start && now <= regular.end) return 'Market open';
    if (period?.pre?.start && period?.pre?.end && now >= period.pre.start && now < regular.start) return 'Pre-market';
    if (period?.post?.start && period?.post?.end && now > regular.end && now <= period.post.end) return 'After hours';
    return 'Market closed';
  }
  return 'Market data';
}

function buildYahooQuote(symbol, raw) {
  const meta = raw.meta;
  const lastClose = raw.closes[raw.closes.length - 1];
  const price = num(meta.regularMarketPrice) ?? lastClose;
  const previousClose =
    num(meta.chartPreviousClose) ?? num(meta.previousClose) ?? (raw.closes.length > 1 ? raw.closes[0] : price);
  const change = price - previousClose;
  const changePercent = previousClose ? (change / previousClose) * 100 : num(meta.regularMarketChangePercent) ?? 0;
  const open = num(meta.regularMarketOpen) ?? raw.opens[0] ?? null;
  const dayHigh = num(meta.regularMarketDayHigh) ?? Math.max(...raw.highs);
  const dayLow = num(meta.regularMarketDayLow) ?? Math.min(...raw.lows);
  const fiftyTwoWeekHigh = num(meta.fiftyTwoWeekHigh) ?? Math.max(...raw.highs);
  const fiftyTwoWeekLow = num(meta.fiftyTwoWeekLow) ?? Math.min(...raw.lows);
  const volumeSum = raw.volumes.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0);
  const volume = num(meta.regularMarketVolume) ?? (volumeSum > 0 ? volumeSum : null);

  return {
    symbol: meta.symbol || symbol,
    name: meta.longName || meta.shortName || meta.symbol || symbol,
    shortName: meta.shortName || meta.longName || symbol,
    exchange: meta.fullExchangeName || meta.exchangeName || '',
    currency: meta.currency || 'USD',
    instrumentType: meta.instrumentType || '',
    price,
    previousClose,
    change,
    changePercent,
    open,
    dayHigh,
    dayLow,
    fiftyTwoWeekHigh,
    fiftyTwoWeekLow,
    volume,
    marketTime: num(meta.regularMarketTime) ?? raw.timestamps[raw.timestamps.length - 1],
    marketState: deriveYahooMarketState(meta),
    timezone: meta.exchangeTimezoneName || '',
    sparkline: raw.closes,
    timestamps: raw.timestamps,
    source: 'Yahoo Finance',
  };
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------
export async function getQuote(symbol) {
  const normalized = String(symbol).toUpperCase();
  return cached(
    `quote:${normalized}`,
    4000,
    async () => {
      try {
        const raw = await fetchYahooRaw(normalized, '1d', '5m', 4000);
        return buildYahooQuote(normalized, raw);
      } catch (err) {
        if (!isQuietYahooError(err)) {
          console.warn(`[quote] Yahoo failed for ${normalized}: ${err.message}. Using CNBC fallback.`);
        }
        return getCnbcFallbackQuote(normalized);
      }
    },
    { staleMs: 2 * DAY_MS, label: `quote ${normalized}` }
  );
}

/**
 * Fetches several quotes. Normally uses the per-symbol Yahoo-first path (throttled).
 * While Yahoo is in cooldown, one CNBC batch request + per-symbol sparkline fetches are used.
 */
export async function getQuotes(symbols) {
  const unique = Array.from(new Set(symbols.map((symbol) => String(symbol).toUpperCase())));
  const quotes = new Map();
  const errors = new Map();
  if (!unique.length) return { quotes, errors };

  if (isYahooCoolingDown()) {
    try {
      const batch = await getCnbcBatchQuotes(unique);
      for (const symbol of unique) {
        if (batch.has(symbol)) quotes.set(symbol, batch.get(symbol));
        else errors.set(symbol, new Error(`No market data was found for ${symbol}.`));
      }
      return { quotes, errors };
    } catch (err) {
      for (const symbol of unique) errors.set(symbol, err);
      return { quotes, errors };
    }
  }

  const settled = await Promise.allSettled(unique.map((symbol) => getQuote(symbol)));
  settled.forEach((result, index) => {
    const symbol = unique[index];
    if (result.status === 'fulfilled') quotes.set(symbol, result.value);
    else errors.set(symbol, result.reason || new Error('Quote unavailable'));
  });
  return { quotes, errors };
}

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------
export async function getChart(symbol, rangeKey = '1d') {
  const normalized = String(symbol).toUpperCase();
  const key = String(rangeKey || '1d').toLowerCase();
  const config = RANGE_CONFIG[key];
  if (!config) {
    const err = new Error('Unsupported chart range. Use 1d, 5d, 1m, 6m, or 1y.');
    err.status = 400;
    throw err;
  }

  return cached(
    `chartres:${normalized}:${key}`,
    config.ttl,
    async () => {
      try {
        const raw = await fetchYahooRaw(normalized, config.range, config.interval, config.ttl);
        const meta = raw.meta;
        const price = num(meta.regularMarketPrice) ?? raw.closes[raw.closes.length - 1];
        const previousClose = num(meta.chartPreviousClose) ?? num(meta.previousClose) ?? raw.closes[0] ?? price;
        return {
          symbol: meta.symbol || normalized,
          range: key,
          interval: config.interval,
          currency: meta.currency || 'USD',
          timezone: meta.exchangeTimezoneName || '',
          points: raw.timestamps.map((t, index) => ({ t, c: raw.closes[index] })),
          previousClose,
          last: price,
          source: 'Yahoo Finance',
        };
      } catch (err) {
        if (!isQuietYahooError(err)) {
          console.warn(`[chart] Yahoo failed for ${normalized} ${key}: ${err.message}. Using CNBC fallback.`);
        }
        return getCnbcFallbackChart(normalized, key);
      }
    },
    { staleMs: 2 * DAY_MS, label: `chart result ${normalized} ${key}` }
  );
}

export async function getCandles(symbol, timeframe = '1d') {
  const normalized = String(symbol).toUpperCase();
  const key = String(timeframe || '1d').toLowerCase();
  const config = CANDLE_CONFIG[key];
  if (!config) {
    const err = new Error('Unsupported chart timeframe. Use 1d, 1w, 1m, 5m, 15m, 1h, 1min, or 10s.');
    err.status = 400;
    throw err;
  }
  const outputInterval = config.outputInterval || config.interval;

  return cached(
    `candles:${normalized}:${key}`,
    config.ttl,
    async () => {
      try {
        const raw = await fetchYahooRaw(normalized, config.range, config.interval, config.ttl);
        const meta = raw.meta || {};
        const price = num(meta.regularMarketPrice) ?? raw.closes[raw.closes.length - 1];
        const previousClose = num(meta.chartPreviousClose) ?? num(meta.previousClose) ?? raw.closes[0] ?? price;
        const candles = [];
        for (let i = 0; i < raw.timestamps.length; i += 1) {
          const o = raw.opens[i];
          const h = raw.highs[i];
          const l = raw.lows[i];
          const c = raw.closes[i];
          const v = raw.volumes[i];
          if (![o, h, l, c].every(Number.isFinite)) continue;
          candles.push({
            t: raw.timestamps[i],
            o,
            h: Math.max(h, o, c),
            l: Math.min(l, o, c),
            c,
            v: Number.isFinite(v) ? v : 0,
          });
        }
        if (!candles.length) throw new Error(`No price history found for ${normalized}`);
        const resampled = Boolean(config.resampleSeconds);
        const series = resampled
          ? resampleIntoSubBuckets(candles, 60, config.resampleSeconds, MAX_CANDLES)
          : capCandles(candles, MAX_CANDLES);
        if (!series.length) throw new Error(`No price history found for ${normalized}`);
        return {
          symbol: meta.symbol || normalized,
          name: meta.longName || meta.shortName || meta.symbol || normalized,
          timeframe: key,
          interval: outputInterval,
          intraday: config.intraday,
          resampled,
          baseInterval: resampled ? config.interval : null,
          currency: meta.currency || 'USD',
          timezone: meta.exchangeTimezoneName || '',
          candles: series,
          previousClose,
          last: price,
          source: 'Yahoo Finance',
          note: resampled ? config.note : null,
        };
      } catch (err) {
        if (!isQuietYahooError(err)) {
          console.warn(`[candles] Yahoo failed for ${normalized} ${key}: ${err.message}. Using CNBC fallback.`);
        }
        return getCnbcFallbackCandles(normalized, key);
      }
    },
    { staleMs: 2 * DAY_MS, label: `candles ${normalized} ${key}` }
  );
}

/**
 * Small live refresh for fast charts: returns one updated candle (and the live price)
 * instead of the whole series. Only 10s and 1min are supported.
 */
export async function getLatestCandle(symbol, timeframe = '10s') {
  const normalized = String(symbol).toUpperCase();
  const key = String(timeframe || '10s').toLowerCase();
  if (!tailTimeframeConfig(key)) {
    const err = new Error('Latest candle refresh is supported for 10s and 1min timeframes.');
    err.status = 400;
    throw err;
  }
  const series = await getCandles(normalized, key);
  let quote = null;
  try {
    quote = await getQuote(normalized);
  } catch {
    quote = null;
  }
  const applied = applyLatestQuote(series, quote, key);
  return {
    symbol: series.symbol,
    name: series.name,
    timeframe: key,
    interval: series.interval,
    intraday: series.intraday,
    resampled: series.resampled,
    baseInterval: series.baseInterval,
    currency: series.currency,
    timezone: series.timezone,
    source: series.source,
    quoteSource: quote?.source || series.source,
    note: series.note,
    previousClose: series.previousClose,
    ...applied,
  };
}

export async function getDaily(symbol) {
  const normalized = String(symbol).toUpperCase();
  return cached(
    `daily:${normalized}`,
    5 * 60 * 1000,
    async () => {
      try {
        return await fetchYahooRaw(normalized, '1y', '1d', 5 * 60 * 1000);
      } catch (err) {
        if (!isQuietYahooError(err)) {
          console.warn(`[daily] Yahoo failed for ${normalized}: ${err.message}. Using CNBC fallback.`);
        }
        return getCnbcFallbackDaily(normalized);
      }
    },
    { staleMs: 3 * DAY_MS, label: `daily ${normalized}` }
  );
}

// ---------------------------------------------------------------------------
// Fundamentals
// ---------------------------------------------------------------------------
function pickFundamentalValue(results, type) {
  const row = results.find((item) => {
    const types = item?.meta?.type;
    return Array.isArray(types) ? types[0] === type : types === type;
  });
  const series = row?.[type];
  if (!Array.isArray(series)) return null;
  const valid = series
    .filter((entry) => entry && Number.isFinite(entry.reportedValue?.raw) && entry.asOfDate)
    .sort((a, b) => String(a.asOfDate).localeCompare(String(b.asOfDate)));
  if (!valid.length) return null;
  const latest = valid[valid.length - 1];
  return { value: latest.reportedValue.raw, asOfDate: latest.asOfDate };
}

async function fetchYahooFundamentals(symbol) {
  const now = Math.floor(Date.now() / 1000);
  const json = await yahooGet(
    `/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}`,
    {
      symbol,
      type: 'quarterlyOrdinarySharesNumber,annualOrdinarySharesNumber,annualPeRatio,quarterlyPeRatio',
      period1: '1577836800',
      period2: String(now + 5 * 86400),
      merge: 'false',
    },
    { hosts: [HOST_1, HOST_2] }
  );
  const results = Array.isArray(json?.timeseries?.result) ? json.timeseries.result : [];
  const shares =
    pickFundamentalValue(results, 'quarterlyOrdinarySharesNumber') ||
    pickFundamentalValue(results, 'annualOrdinarySharesNumber');
  const annualPe = pickFundamentalValue(results, 'annualPeRatio');
  const quarterlyPe = pickFundamentalValue(results, 'quarterlyPeRatio');
  const chosenPe = annualPe || quarterlyPe;
  return {
    marketCap: null,
    sharesOutstanding: shares?.value ?? null,
    sharesAsOf: shares?.asOfDate ?? null,
    peRatio: chosenPe?.value ?? null,
    peBasis: annualPe ? 'annual' : quarterlyPe ? 'latest quarter' : null,
    peAsOf: chosenPe?.asOfDate ?? null,
  };
}

export async function getFundamentals(symbol) {
  const normalized = String(symbol).toUpperCase();
  return cached(
    `fundamentals:${normalized}`,
    12 * 60 * 60 * 1000,
    async () => {
      let yahooFundamentals = null;
      try {
        yahooFundamentals = await fetchYahooFundamentals(normalized);
      } catch (err) {
        if (!isQuietYahooError(err)) {
          console.warn(`[fundamentals] Yahoo failed for ${normalized}: ${err.message}. Using CNBC fallback.`);
        }
      }

      const hasYahooFigures =
        yahooFundamentals &&
        (yahooFundamentals.sharesOutstanding != null || yahooFundamentals.peRatio != null);
      if (hasYahooFigures) return { ...NULL_FUNDAMENTALS, ...yahooFundamentals };

      const cnbc = await getCnbcFallbackFundamentals(normalized).catch(() => null);
      const hasCnbcFigures = cnbc && (cnbc.marketCap != null || cnbc.sharesOutstanding != null || cnbc.peRatio != null);
      if (hasCnbcFigures) return { ...NULL_FUNDAMENTALS, ...cnbc };
      return { ...NULL_FUNDAMENTALS, ...(yahooFundamentals || {}) };
    },
    { staleMs: 7 * DAY_MS, label: `fundamentals ${normalized}` }
  );
}

export async function getOverview(symbol) {
  const normalized = String(symbol).toUpperCase();
  const [quote, daily, yahooFund] = await Promise.all([
    getQuote(normalized),
    getDaily(normalized).catch(() => null),
    getFundamentals(normalized).catch(() => ({ ...NULL_FUNDAMENTALS })),
  ]);
  const fund = { ...NULL_FUNDAMENTALS, ...(yahooFund || {}) };
  const avgVolume30 = daily ? averageLast(daily.volumes, 30) : null;
  const marketCap =
    fund.marketCap != null
      ? fund.marketCap
      : fund.sharesOutstanding != null && Number.isFinite(quote.price)
        ? fund.sharesOutstanding * quote.price
        : null;

  return {
    ...quote,
    marketCap,
    peRatio: fund.peRatio,
    peBasis: fund.peBasis,
    peAsOf: fund.peAsOf,
    sharesOutstanding: fund.sharesOutstanding,
    sharesAsOf: fund.sharesAsOf,
    avgVolume30,
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
function localSearch(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const upper = q.toUpperCase();
  const matches = LOCAL_DIRECTORY.filter(
    (item) =>
      item.symbol.toUpperCase() === upper ||
      item.symbol.toLowerCase().startsWith(q) ||
      item.name.toLowerCase().includes(q)
  );
  const ranked = matches.sort((a, b) => {
    const aExact = a.symbol.toUpperCase() === upper ? 0 : a.symbol.toLowerCase().startsWith(q) ? 1 : 2;
    const bExact = b.symbol.toUpperCase() === upper ? 0 : b.symbol.toLowerCase().startsWith(q) ? 1 : 2;
    return aExact - bExact;
  });
  return ranked.slice(0, 8).map((item) => ({
    symbol: item.symbol,
    name: item.name,
    exchange: item.exchange,
    type: item.type,
    typeLabel: TYPE_LABELS[item.type] || 'Stock',
    sector: '',
  }));
}

export async function searchSymbols(query) {
  const q = String(query || '').trim();
  if (!q) return [];

  return cached(
    `search:${q.toLowerCase()}`,
    5 * 60 * 1000,
    async () => {
      let remote = [];
      try {
        const json = await yahooGet(
          '/v1/finance/search',
          {
            q,
            quotesCount: '10',
            newsCount: '0',
            enableFuzzyQuery: 'false',
            quotesQueryId: 'tss_match_phrase_query',
          },
          { hosts: [HOST_2, HOST_1] }
        );
        const allowed = new Set(['EQUITY', 'ETF', 'CRYPTOCURRENCY', 'INDEX', 'MUTUALFUND']);
        const quotes = Array.isArray(json?.quotes) ? json.quotes : [];
        remote = quotes
          .filter((item) => {
            if (!item?.symbol) return false;
            if (item.quoteType && !allowed.has(item.quoteType)) return false;
            if (String(item.symbol).includes('=')) return false;
            return true;
          })
          .map((item) => ({
            symbol: String(item.symbol).toUpperCase(),
            name: item.longname || item.shortname || item.symbol,
            exchange: item.exchDisp || item.exchange || '',
            type: item.quoteType || 'EQUITY',
            typeLabel: TYPE_LABELS[item.quoteType] || 'Stock',
            sector: item.sector || '',
          }))
          .slice(0, 8);
      } catch (err) {
        if (!isQuietYahooError(err)) console.warn(`[search] Yahoo search failed: ${err.message}. Using local directory.`);
      }

      const local = localSearch(q);
      const seen = new Set(remote.map((item) => item.symbol));
      const merged = [...remote, ...local.filter((item) => !seen.has(item.symbol))];
      return merged.slice(0, 8);
    },
    { staleMs: 60 * 60 * 1000, label: `search ${q}` }
  );
}

export async function getIndexQuotes() {
  const symbols = INDICES.map((index) => index.symbol);
  const { quotes } = await getQuotes(symbols);
  return INDICES.map((index) => {
    const quote = quotes.get(index.symbol);
    if (!quote) return null;
    return {
      symbol: index.symbol,
      label: index.label,
      price: quote.price,
      change: quote.change,
      changePercent: quote.changePercent,
      marketState: quote.marketState,
    };
  }).filter(Boolean);
}

export { isCryptoSymbol };
