import { cached } from './cache.js';
import { getJson } from './http.js';

const QUOTE_URL = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol';
const CHART_BASE = 'https://ts-api.cnbc.com/harmony/app/charts';
const DAY_MS = 24 * 60 * 60 * 1000;

const SYMBOL_MAP = {
  '^GSPC': '.SPX',
  '^IXIC': '.IXIC',
  '^DJI': '.DJI',
};

const EMPTY_FUNDAMENTALS = {
  marketCap: null,
  sharesOutstanding: null,
  sharesAsOf: null,
  peRatio: null,
  peBasis: null,
  peAsOf: null,
};

const cnbcHints = new Map();
const etFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function isCryptoSymbol(symbol) {
  const value = String(symbol || '').toUpperCase();
  return /-(USD|EUR|GBP)$/.test(value) || /^[A-Z0-9]+=$/.test(value);
}

export function mapCnbcSymbol(symbol) {
  const value = String(symbol || '').trim().toUpperCase();
  if (SYMBOL_MAP[value]) return SYMBOL_MAP[value];
  if (/-(USD|EUR|GBP)$/.test(value)) return `${value.split('-')[0]}=`;
  return value;
}

function parseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[$,%\s]/g, '').replace(/^\+/, '');
  if (!cleaned || cleaned === '--' || cleaned === 'N/A') return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseCompact(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[$,%\s]/g, '').replace(/^\+/, '');
  const match = cleaned.match(/^([+-]?[\d.]+)([TBMK])?$/i);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const multipliers = { T: 1e12, B: 1e9, M: 1e6, K: 1e3 };
  const multiplier = match[2] ? multipliers[match[2].toUpperCase()] || 1 : 1;
  return base * multiplier;
}

function deriveUsMarketState() {
  try {
    const parts = Object.fromEntries(etFormatter.formatToParts(new Date()).map((part) => [part.type, part.value]));
    if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return 'Market closed';
    const minutes = Number(parts.hour) * 60 + Number(parts.minute);
    if (minutes >= 4 * 60 && minutes < 9 * 60 + 30) return 'Pre-market';
    if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) return 'Market open';
    if (minutes >= 16 * 60 && minutes < 20 * 60) return 'After hours';
    return 'Market closed';
  } catch {
    return 'Market closed';
  }
}

function parseCnbcTimestamp(value) {
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  return null;
}

async function fetchCnbcQuotesRaw(symbols) {
  const requested = Array.from(new Set(symbols.map((symbol) => String(symbol).toUpperCase())));
  const mapped = requested.map(mapCnbcSymbol);
  const cacheKey = `cnbc:quotes:${[...mapped].sort().join('|')}`;
  return cached(
    cacheKey,
    4000,
    async () => {
      const params = new URLSearchParams({
        symbols: mapped.join('|'),
        requestMethod: 'itv',
        noform: '1',
        partnerId: '2',
        fund: '1',
        exthrs: '1',
        events: '1',
        output: 'json',
      });
      const json = await getJson(`${QUOTE_URL}?${params.toString()}`, { timeoutMs: 8000 });
      const list = json?.FormattedQuoteResult?.FormattedQuote;
      const rows = Array.isArray(list) ? list : list ? [list] : [];
      const bySymbol = new Map();
      for (const item of rows) {
        if (!item || typeof item.symbol !== 'string') continue;
        const original = requested.find((symbol) => mapCnbcSymbol(symbol) === item.symbol);
        if (original) bySymbol.set(original, item);
      }
      return bySymbol;
    },
    { staleMs: 2 * 60 * 1000, label: `CNBC quotes ${mapped.join(',')}` }
  );
}

async function fetchCnbcChartRaw(timeframe, symbol) {
  const mapped = mapCnbcSymbol(symbol);
  const tf = String(timeframe || '1D').toUpperCase();
  const ttl = tf === '1D' ? 45000 : tf === '5D' ? 90000 : 5 * 60 * 1000;
  return cached(
    `cnbc:chart:${mapped}:${tf}`,
    ttl,
    async () => {
      const url = `${CHART_BASE}/${encodeURIComponent(tf)}.json?symbol=${encodeURIComponent(mapped)}`;
      const json = await getJson(url, { timeoutMs: 9000 });
      const bars = json?.barData?.priceBars;
      if (!Array.isArray(bars) || !bars.length) throw new Error(`No CNBC chart data for ${symbol}`);
      const parsed = [];
      for (const bar of bars) {
        const t = Math.floor(Number(bar.tradeTimeinMills) / 1000);
        const close = Number(bar.close);
        if (!Number.isFinite(t) || !Number.isFinite(close)) continue;
        const high = Number(bar.high);
        const low = Number(bar.low);
        const open = Number(bar.open);
        parsed.push({
          t,
          o: Number.isFinite(open) ? open : close,
          h: Number.isFinite(high) ? high : close,
          l: Number.isFinite(low) ? low : close,
          c: close,
          v: Number.isFinite(Number(bar.volume)) ? Number(bar.volume) : 0,
        });
      }
      parsed.sort((a, b) => a.t - b.t);
      if (!parsed.length) throw new Error(`No CNBC chart data for ${symbol}`);
      return parsed;
    },
    { staleMs: 2 * DAY_MS, label: `CNBC chart ${mapped} ${tf}` }
  );
}

function barsToSeries(bars) {
  return {
    timestamps: bars.map((bar) => bar.t),
    opens: bars.map((bar) => bar.o),
    highs: bars.map((bar) => bar.h),
    lows: bars.map((bar) => bar.l),
    closes: bars.map((bar) => bar.c),
    volumes: bars.map((bar) => bar.v),
  };
}

function resample(bars, bucketSeconds) {
  const buckets = new Map();
  for (const bar of bars) {
    const key = Math.floor(bar.t / bucketSeconds) * bucketSeconds;
    const current = buckets.get(key);
    if (!current) {
      buckets.set(key, { t: key, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v });
    } else {
      current.h = Math.max(current.h, bar.h);
      current.l = Math.min(current.l, bar.l);
      current.c = bar.c;
      current.v += bar.v;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.t - b.t);
}

function regularSessionGroups(bars) {
  const groups = new Map();
  for (const bar of bars) {
    let parts;
    try {
      parts = Object.fromEntries(etFormatter.formatToParts(new Date(bar.t * 1000)).map((part) => [part.type, part.value]));
    } catch {
      continue;
    }
    const weekday = parts.weekday;
    if (weekday === 'Sat' || weekday === 'Sun') continue;
    const minutes = Number(parts.hour) * 60 + Number(parts.minute);
    if (minutes < 9 * 60 + 30 || minutes > 16 * 60) continue;
    const key = `${parts.year}-${parts.month}-${parts.day}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(bar);
  }
  return Array.from(groups.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, list]) => list);
}

export async function getCnbcSeries(symbol, rangeKey) {
  const normalized = String(symbol || '').toUpperCase();
  const key = String(rangeKey || '1d').toLowerCase();
  const crypto = isCryptoSymbol(normalized);
  const ttl = key === '1d' ? 60000 : key === '5d' ? 90000 : 300000;
  const cacheKey = `cnbc:series:${mapCnbcSymbol(normalized)}:${key}`;

  return cached(
    cacheKey,
    ttl,
    async () => {
      if (key === '1d') {
        if (crypto) {
          const raw = await fetchCnbcChartRaw('1D', normalized);
          const bars = resample(raw, 15 * 60).slice(-96);
          return barsToSeries(bars);
        }
        // CNBC's 5D feed has no bars for some funds. Its 1D feed holds several sessions of 1-minute bars.
        let sessions = [];
        try {
          sessions = regularSessionGroups(await fetchCnbcChartRaw('5D', normalized));
        } catch {
          sessions = [];
        }
        if (sessions.length) return barsToSeries(sessions[sessions.length - 1]);
        const fallbackRaw = await fetchCnbcChartRaw('1D', normalized).catch(() => null);
        if (!fallbackRaw) throw new Error(`No CNBC chart data for ${normalized}`);
        const fallbackSessions = regularSessionGroups(fallbackRaw);
        if (fallbackSessions.length) return barsToSeries(fallbackSessions[fallbackSessions.length - 1]);
        return barsToSeries(resample(fallbackRaw, 5 * 60));
      }

      if (key === '5d') {
        if (crypto) {
          const raw = await fetchCnbcChartRaw('5D', normalized);
          const bars = resample(raw, 30 * 60).slice(-240);
          return barsToSeries(bars);
        }
        let raw = null;
        try {
          raw = await fetchCnbcChartRaw('5D', normalized);
        } catch {
          raw = null;
        }
        const fallbackRaw = raw || (await fetchCnbcChartRaw('1D', normalized).catch(() => null));
        if (!fallbackRaw) throw new Error(`No CNBC chart data for ${normalized}`);
        const sessions = regularSessionGroups(fallbackRaw);
        if (sessions.length) return barsToSeries(sessions.slice(-5).flat());
        return barsToSeries(raw || fallbackRaw);
      }

      // CNBC's "1M" chart actually returns roughly a year of daily bars. Slice what each range needs.
      // Retry once because the feed sometimes returns a short 503 error.
      let raw = null;
      try {
        raw = await fetchCnbcChartRaw('1M', normalized);
      } catch {
        raw = await fetchCnbcChartRaw('1M', normalized).catch(() => null);
      }
      if (!raw) throw new Error(`No CNBC chart data for ${normalized}`);
      const count = key === '1m' ? 22 : key === '6m' ? 126 : 250;
      return barsToSeries(raw.slice(-count));
    },
    { staleMs: 2 * DAY_MS, label: `CNBC series ${normalized} ${key}` }
  );
}

function buildFundamentalsHint(raw) {
  const marketCap = parseCompact(raw?.mktcapView);
  const sharesOutstanding = parseCompact(raw?.sharesout);
  const peRatio = parseNumber(raw?.pe);
  const basis = peRatio != null ? 'latest reported' : null;
  return {
    marketCap,
    sharesOutstanding,
    sharesAsOf: null,
    peRatio,
    peBasis: basis,
    peAsOf: null,
  };
}

async function buildCnbcQuote(symbol, raw) {
  const normalized = String(symbol).toUpperCase();
  if (!raw || parseNumber(raw.last) == null) {
    const err = new Error(`No market data found for ${normalized}`);
    err.status = 404;
    throw err;
  }
  // The quote itself is valid even when the chart feed has no bars for this fund.
  let spark = { timestamps: [], opens: [], highs: [], lows: [], closes: [], volumes: [] };
  try {
    spark = await getCnbcSeries(normalized, '1d');
  } catch {
    spark = { timestamps: [], opens: [], highs: [], lows: [], closes: [], volumes: [] };
  }
  const crypto = isCryptoSymbol(normalized) || raw.type === 'CURRENCY';
  const price = parseNumber(raw.last);
  const change = parseNumber(raw.change) ?? 0;
  const changePercent = parseNumber(raw.change_pct) ?? (price - change !== 0 ? (change / (price - change)) * 100 : 0);
  const previousClose = price - change;

  const openRaw = parseNumber(raw.open);
  const highRaw = parseNumber(raw.high);
  const lowRaw = parseNumber(raw.low);
  const sparkHigh = spark.highs.length ? Math.max(...spark.highs) : null;
  const sparkLow = spark.lows.length ? Math.min(...spark.lows) : null;
  const dayHigh = highRaw != null && highRaw > 0 ? highRaw : sparkHigh ?? price;
  const dayLow = lowRaw != null && lowRaw > 0 ? lowRaw : sparkLow ?? price;
  const open = openRaw != null && openRaw > 0 ? openRaw : spark.opens[0] ?? null;

  const yrHigh = parseNumber(raw.yrhiprice) ?? sparkHigh ?? price;
  const yrLow = parseNumber(raw.yrloprice) ?? sparkLow ?? price;
  const rawVolume = parseNumber(raw.volume);
  const volume = rawVolume != null && rawVolume > 0 ? rawVolume : rawVolume === 0 ? 0 : null;

  const lastBarTime = spark.timestamps.length ? spark.timestamps[spark.timestamps.length - 1] : null;
  const marketTime =
    lastBarTime ?? parseCnbcTimestamp(raw.last_time) ?? Math.floor(Date.now() / 1000);

  let instrumentType = 'EQUITY';
  if (crypto) instrumentType = 'CRYPTOCURRENCY';
  else if (raw.type === 'INDEX') instrumentType = 'INDEX';
  else if (/etf|exchange traded fund/i.test(`${raw.subType || ''} ${raw.name || ''}`)) instrumentType = 'ETF';

  const name = normalized === 'BTC-USD' ? 'Bitcoin USD' : raw.name || raw.shortName || normalized;
  const sparkline = [...spark.closes];
  const timestamps = [...spark.timestamps];
  if (!sparkline.length) {
    sparkline.push(price);
    timestamps.push(marketTime);
  } else {
    // Keep the latest live price at the final point without inventing a timestamp outside the session.
    sparkline[sparkline.length - 1] = price;
  }

  cnbcHints.set(normalized, { hint: buildFundamentalsHint(raw), at: Date.now() });

  return {
    symbol: normalized,
    name,
    shortName: raw.onAirName || raw.shortName || name,
    exchange: raw.exchange || '',
    currency: raw.currencyCode || 'USD',
    instrumentType,
    price,
    previousClose,
    change,
    changePercent,
    open,
    dayHigh,
    dayLow,
    fiftyTwoWeekHigh: yrHigh,
    fiftyTwoWeekLow: yrLow,
    volume,
    marketTime,
    marketState: crypto ? '24/7' : deriveUsMarketState(),
    timezone: 'America/New_York',
    sparkline,
    timestamps,
    source: 'CNBC',
  };
}

export async function getCnbcFallbackQuote(symbol) {
  const normalized = String(symbol).toUpperCase();
  const quoteMap = await fetchCnbcQuotesRaw([normalized]);
  const raw = quoteMap.get(normalized);
  return buildCnbcQuote(normalized, raw);
}

export async function getCnbcBatchQuotes(symbols) {
  const normalized = symbols.map((symbol) => String(symbol).toUpperCase());
  const quoteMap = await fetchCnbcQuotesRaw(normalized);
  const result = new Map();
  await Promise.all(
    normalized.map(async (symbol) => {
      const raw = quoteMap.get(symbol);
      if (!raw || parseNumber(raw.last) == null) return;
      try {
        const quote = await buildCnbcQuote(symbol, raw);
        result.set(symbol, quote);
      } catch (err) {
        console.warn(`[cnbc] Could not build fallback quote for ${symbol}: ${err.message}`);
      }
    })
  );
  return result;
}

export async function getCnbcFallbackChart(symbol, rangeKey) {
  const normalized = String(symbol).toUpperCase();
  const key = String(rangeKey || '1d').toLowerCase();
  const [series, quoteMap] = await Promise.all([getCnbcSeries(normalized, key), fetchCnbcQuotesRaw([normalized])]);
  const raw = quoteMap.get(normalized);
  const price = parseNumber(raw?.last) ?? series.closes[series.closes.length - 1];
  const change = parseNumber(raw?.change) ?? 0;
  const previousClose = raw && parseNumber(raw.last) != null ? price - change : series.closes[0] ?? price;

  const timestamps = [...series.timestamps];
  const closes = [...series.closes];
  if (key === '1d' && closes.length) {
    // Move the final close to the live price. Do not append a new timestamp: after hours that would stretch
    // the 1D axis from the market close to the current clock time.
    closes[closes.length - 1] = price;
  }

  const interval = key === '1d' ? '5m' : key === '5d' ? '5m' : '1d';
  return {
    symbol: normalized,
    range: key,
    interval,
    currency: raw?.currencyCode || 'USD',
    timezone: 'America/New_York',
    points: timestamps.map((t, index) => ({ t, c: closes[index] })),
    previousClose,
    last: price,
    source: 'CNBC',
  };
}

export async function getCnbcFallbackDaily(symbol) {
  return getCnbcSeries(symbol, '1y');
}

export async function getCnbcFallbackFundamentals(symbol) {
  const normalized = String(symbol).toUpperCase();
  const cachedHint = cnbcHints.get(normalized);
  if (cachedHint && Date.now() - cachedHint.at < 12 * 60 * 60 * 1000) return cachedHint.hint;
  try {
    const quoteMap = await fetchCnbcQuotesRaw([normalized]);
    const raw = quoteMap.get(normalized);
    if (!raw) return { ...EMPTY_FUNDAMENTALS };
    const hint = buildFundamentalsHint(raw);
    cnbcHints.set(normalized, { hint, at: Date.now() });
    return hint;
  } catch {
    return { ...EMPTY_FUNDAMENTALS };
  }
}

export { EMPTY_FUNDAMENTALS as EMPTY_CNBC_FUNDAMENTALS };
