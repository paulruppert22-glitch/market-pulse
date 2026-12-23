import { cached } from './cache.js';
import { getCnbcIdeaQuotes, getCnbcSeries } from './cnbc.js';
import { getDaily, getOverview } from './yahoo.js';

// Curated scan list of niche US-listed stocks in small and mid caps. The two idea lists are
// built only from live market data for these symbols: prices, daily candles, volume, P/E
// and market cap. Edit this list to change which stocks are scanned.
export const IDEA_UNIVERSE = [
  // Consumer and retail
  'ANF', 'AEO', 'URBN', 'DKS', 'CROX', 'ONON', 'BIRK', 'PVH', 'KSS', 'M', 'OLLI',
  'SFM', 'BLMN', 'YETI', 'ELF', 'CELH', 'HIMS', 'ETSY',
  // Technology, software and fintech
  'NBIS', 'SOFI', 'UPST', 'AFRM', 'RKLB', 'JOBY', 'ASTS', 'IONQ', 'CRDO', 'MTSI', 'SYNA',
  'WOLF', 'SANM', 'CLS', 'LITE', 'PATH', 'BILL', 'ESTC', 'QTWO', 'CARS', 'ROKU', 'DUOL',
  'OSCR', 'DOCS',
  // Energy, materials and industrials
  'RRC', 'AR', 'CHRD', 'MTDR', 'PBF', 'RIG', 'LBRT', 'MUR', 'MP', 'LAC', 'CDE', 'PAAS',
  'UEC', 'LEU', 'AA', 'CENX', 'WOR', 'CLF', 'X', 'ALK', 'LUV', 'KTOS', 'PWR', 'ARMK',
  // Housing and building
  'GRBK', 'MTH', 'CCS', 'CVCO', 'SKY', 'UFPI', 'IBP', 'TREX',
  // Finance and insurance
  'OPEN', 'OPFI', 'PAGS', 'DLO', 'WAL', 'ZION', 'PNFP', 'KNSL', 'PLMR', 'HRTG', 'GL',
  // Health care and services
  'OMDA', 'HCKT', 'AMN', 'ACHC', 'UHS', 'THC', 'CYH', 'SGRY',
];

export const IDEA_LIST_LIMIT = 8;
export const IDEAS_CACHE_MS = 60 * 1000;
export const IDEAS_REFRESH_MS = 30 * 1000;
const IDEA_SCAN_CONCURRENCY = 12;
const IDEA_FALLBACK_CONCURRENCY = 6;

export const SHORT_WARNING =
  'Shorting can go against you: if the price rises, you can lose more than you put in.';
export const IDEAS_DISCLAIMER = 'For information only. This is not financial advice.';
export const IDEAS_SOURCE = 'CNBC, with Yahoo Finance as a backup';

// Every rule below is checked against live data. Nothing is filled in when a figure is missing.
export const BUY_RULES = {
  minMarketCap: 300e6,
  maxMarketCap: 10e9,
  maxPe: 30,
  minReturn1M: 0,
  minReturn3M: 8,
  minUpWeekShare: 0.5,
  maxAboveSma50Percent: 35,
};

export const SHORT_RULES = {
  maxReturn1M: 0,
  maxReturn3M: -8,
  minDownWeekShare: 0.5,
};

export const BUY_RULE_TEXT =
  'Buy ideas: a niche small or mid-cap stock (market cap $300 million to $10 billion) with P/E above 0 and up to 30, gains over the last 1 and 3 months, the price above its 50-day average, the 50-day average above the 200-day average, and gains in at least half of the last 13 weeks.';
export const SHORT_RULE_TEXT =
  'Short ideas: a stock from the same list with losses over the last 1 and 3 months, the price below its 50-day average, the 50-day average below the 200-day average, and losses in at least half of the last 13 weeks.';

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function fmtAbsPercent(value) {
  return `${Math.abs(value).toFixed(1)}%`;
}

function fmtPe(value) {
  return value.toFixed(1);
}

function fmtCap(value) {
  if (!Number.isFinite(value)) return 'N/A';
  const abs = Math.abs(value);
  if (abs >= 1e12) return `$${(value / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

function averageLast(values, count) {
  if (!Array.isArray(values) || values.length < count) return null;
  let sum = 0;
  for (let i = values.length - count; i < values.length; i += 1) sum += values[i];
  return sum / count;
}

/**
 * Builds momentum and trend figures from one year of daily candles plus the live quote price.
 * Returns null when there is not enough history for the 1-month and 3-month returns.
 */
export function computeIdeaMetrics(quote, series) {
  const price = Number(quote?.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  const rawCloses = Array.isArray(series?.closes) ? series.closes : [];
  const rawVolumes = Array.isArray(series?.volumes) ? series.volumes : [];
  const closes = [];
  const volumes = [];
  for (let i = 0; i < rawCloses.length; i += 1) {
    const close = Number(rawCloses[i]);
    if (!Number.isFinite(close) || close <= 0) continue;
    closes.push(close);
    const volume = Number(rawVolumes[i]);
    volumes.push(Number.isFinite(volume) && volume > 0 ? volume : 0);
  }
  const n = closes.length;
  if (n < 64) return null;

  const sma50 = averageLast(closes, 50);
  const sma200 = averageLast(closes, 200);
  const return1M = (price / closes[n - 22] - 1) * 100;
  const return3M = (price / closes[n - 64] - 1) * 100;
  const volumeAvg10 = averageLast(volumes, 10);
  const volumeAvg50 = averageLast(volumes, 50);
  const volumeRatio = volumeAvg10 != null && volumeAvg50 != null && volumeAvg50 > 0 ? volumeAvg10 / volumeAvg50 : null;

  // Weekly closes: every fifth daily close, newest 14 points, so up to 13 weekly moves.
  const weekly = [];
  for (let weeksBack = 13; weeksBack >= 0; weeksBack -= 1) {
    const index = n - 1 - weeksBack * 5;
    if (index >= 0) weekly.push(closes[index]);
  }
  let upWeeks = 0;
  let downWeeks = 0;
  for (let i = 1; i < weekly.length; i += 1) {
    if (weekly[i] > weekly[i - 1]) upWeeks += 1;
    else if (weekly[i] < weekly[i - 1]) downWeeks += 1;
  }
  const weeksCounted = weekly.length - 1;
  const hasWeeks = weeksCounted >= 8;

  return {
    bars: n,
    sma50,
    sma200,
    return1M,
    return3M,
    volumeAvg10,
    volumeAvg50,
    volumeRatio,
    upWeeks: hasWeeks ? upWeeks : null,
    downWeeks: hasWeeks ? downWeeks : null,
    weeksCounted: hasWeeks ? weeksCounted : null,
    priceVsSma50Percent: sma50 != null ? (price / sma50 - 1) * 100 : null,
    sma50VsSma200Percent: sma50 != null && sma200 != null ? (sma50 / sma200 - 1) * 100 : null,
  };
}

/**
 * Buy score (0..100): momentum up to 60 points, value up to 40 points.
 * Both parts are rounded first so the total always equals the shown parts.
 */
export function scoreBuyParts(metrics, quote) {
  const r3 = clamp((metrics.return3M ?? 0) / 40, 0, 1) * 20;
  const r1 = clamp((metrics.return1M ?? 0) / 15, 0, 1) * 15;
  const trend =
    (metrics.priceVsSma50Percent != null && metrics.priceVsSma50Percent > 0 ? 8 : 0) +
    (metrics.sma50VsSma200Percent != null && metrics.sma50VsSma200Percent > 0 ? 8 : 0);
  const steady =
    metrics.upWeeks != null && metrics.weeksCounted ? (metrics.upWeeks / metrics.weeksCounted) * 5 : 0;
  const volume = metrics.volumeRatio != null ? clamp((metrics.volumeRatio - 0.8) / 0.7, 0, 1) * 4 : 0;
  const momentum = Math.round(clamp(r3 + r1 + trend + steady + volume, 0, 60));

  const pe = quote?.peRatio;
  const cap = quote?.marketCap;
  const peScore = Number.isFinite(pe) && pe > 0 ? clamp((BUY_RULES.maxPe - pe) / (BUY_RULES.maxPe - 5), 0, 1) * 24 : 0;
  const capScore = Number.isFinite(cap)
    ? clamp((BUY_RULES.maxMarketCap - cap) / (BUY_RULES.maxMarketCap - BUY_RULES.minMarketCap), 0, 1) * 16
    : 0;
  const value = Math.round(clamp(peScore + capScore, 0, 40));
  return { score: momentum + value, primary: momentum, secondary: value };
}

/**
 * Short score (0..100): weakness up to 60 points, overvaluation up to 40 points.
 * A missing P/E earns no overvaluation points and is named in the reason.
 */
export function scoreShortParts(metrics, quote) {
  const r3 = clamp(-(metrics.return3M ?? 0) / 35, 0, 1) * 20;
  const r1 = clamp(-(metrics.return1M ?? 0) / 15, 0, 1) * 15;
  const trend =
    (metrics.priceVsSma50Percent != null && metrics.priceVsSma50Percent < 0 ? 8 : 0) +
    (metrics.sma50VsSma200Percent != null && metrics.sma50VsSma200Percent < 0 ? 8 : 0);
  const steady =
    metrics.downWeeks != null && metrics.weeksCounted ? (metrics.downWeeks / metrics.weeksCounted) * 5 : 0;
  const volume = metrics.volumeRatio != null ? clamp((metrics.volumeRatio - 0.8) / 0.7, 0, 1) * 4 : 0;
  const weakness = Math.round(clamp(r3 + r1 + trend + steady + volume, 0, 60));

  const pe = quote?.peRatio;
  let over = 0;
  if (Number.isFinite(pe)) over = pe < 0 ? 40 : clamp((pe - 20) / 60, 0, 1) * 40;
  const overvaluation = Math.round(clamp(over, 0, 40));
  return { score: weakness + overvaluation, primary: weakness, secondary: overvaluation };
}

export function buildBuyReason(quote, metrics) {
  const parts = [];
  parts.push(`Up ${fmtAbsPercent(metrics.return1M)} in 1 month and ${fmtAbsPercent(metrics.return3M)} in 3 months.`);
  if (metrics.upWeeks != null && metrics.weeksCounted != null) {
    parts.push(`It rose in ${metrics.upWeeks} of the last ${metrics.weeksCounted} weeks.`);
  }
  parts.push(
    `The price is ${fmtAbsPercent(metrics.priceVsSma50Percent)} above its 50-day average, and the 50-day average is ${fmtAbsPercent(metrics.sma50VsSma200Percent)} above the 200-day average.`
  );
  parts.push(`P/E is ${fmtPe(quote.peRatio)} and market cap is ${fmtCap(quote.marketCap)}.`);
  if (metrics.volumeRatio != null) {
    parts.push(`10-day average volume is ${metrics.volumeRatio.toFixed(2)} times the 50-day average.`);
  } else {
    parts.push('Volume data is not available.');
  }
  return parts.join(' ');
}

export function buildShortReason(quote, metrics) {
  const parts = [];
  parts.push(`Down ${fmtAbsPercent(metrics.return1M)} in 1 month and ${fmtAbsPercent(metrics.return3M)} in 3 months.`);
  if (metrics.downWeeks != null && metrics.weeksCounted != null) {
    parts.push(`It fell in ${metrics.downWeeks} of the last ${metrics.weeksCounted} weeks.`);
  }
  parts.push(
    `The price is ${fmtAbsPercent(metrics.priceVsSma50Percent)} below its 50-day average, and the 50-day average is ${fmtAbsPercent(metrics.sma50VsSma200Percent)} below the 200-day average.`
  );
  const pe = quote.peRatio;
  if (!Number.isFinite(pe)) parts.push('P/E is not available, so value was not scored.');
  else if (pe < 0) parts.push('P/E is negative, so the company is losing money.');
  else if (pe > 30) parts.push(`P/E is ${fmtPe(pe)}, which is high.`);
  else parts.push(`P/E is ${fmtPe(pe)}, so the short case rests on the weak price trend, not on high valuation.`);
  if (Number.isFinite(quote.marketCap)) parts.push(`Market cap is ${fmtCap(quote.marketCap)}.`);
  else parts.push('Market cap is not available.');
  if (metrics.volumeRatio != null) {
    parts.push(`10-day average volume is ${metrics.volumeRatio.toFixed(2)} times the 50-day average.`);
  } else {
    parts.push('Volume data is not available.');
  }
  return parts.join(' ');
}

function baseIdea(quote, metrics) {
  return {
    symbol: quote.symbol,
    name: quote.name || quote.symbol,
    exchange: quote.exchange || '',
    currency: quote.currency || 'USD',
    price: quote.price,
    changePercent: Number.isFinite(quote.changePercent) ? quote.changePercent : null,
    marketCap: Number.isFinite(quote.marketCap) ? quote.marketCap : null,
    peRatio: Number.isFinite(quote.peRatio) ? quote.peRatio : null,
    peBasis: quote.peBasis || null,
    source: quote.source || '',
    metrics,
  };
}

export function buildBuyIdea(quote, metrics) {
  if (!quote || !metrics) return null;
  const cap = Number(quote.marketCap);
  const pe = Number(quote.peRatio);
  if (!Number.isFinite(cap) || cap < BUY_RULES.minMarketCap || cap > BUY_RULES.maxMarketCap) return null;
  if (!Number.isFinite(pe) || pe <= 0 || pe > BUY_RULES.maxPe) return null;
  if (metrics.return1M == null || metrics.return3M == null) return null;
  if (metrics.return1M <= BUY_RULES.minReturn1M || metrics.return3M < BUY_RULES.minReturn3M) return null;
  if (metrics.sma50 == null || metrics.sma200 == null) return null;
  if (!(quote.price > metrics.sma50) || !(metrics.sma50 > metrics.sma200)) return null;
  // Keep the move steady: skip spikes far above the 50-day average.
  if (metrics.priceVsSma50Percent == null || metrics.priceVsSma50Percent > BUY_RULES.maxAboveSma50Percent) return null;
  if (metrics.upWeeks == null || metrics.weeksCounted == null) return null;
  if (metrics.upWeeks / metrics.weeksCounted < BUY_RULES.minUpWeekShare) return null;
  const parts = scoreBuyParts(metrics, quote);
  return {
    ...baseIdea(quote, metrics),
    score: parts.score,
    scoreParts: { primary: parts.primary, secondary: parts.secondary },
    reason: buildBuyReason(quote, metrics),
  };
}

export function buildShortIdea(quote, metrics) {
  if (!quote || !metrics) return null;
  if (metrics.return1M == null || metrics.return3M == null) return null;
  if (metrics.return1M >= SHORT_RULES.maxReturn1M || metrics.return3M > SHORT_RULES.maxReturn3M) return null;
  if (metrics.sma50 == null || metrics.sma200 == null) return null;
  if (!(quote.price < metrics.sma50) || !(metrics.sma50 < metrics.sma200)) return null;
  if (metrics.downWeeks == null || metrics.weeksCounted == null) return null;
  if (metrics.downWeeks / metrics.weeksCounted < SHORT_RULES.minDownWeekShare) return null;
  const parts = scoreShortParts(metrics, quote);
  return {
    ...baseIdea(quote, metrics),
    score: parts.score,
    scoreParts: { primary: parts.primary, secondary: parts.secondary },
    reason: buildShortReason(quote, metrics),
  };
}

/**
 * Pure list builder: takes real quote rows and daily candle series and returns the response.
 * Symbols without enough history are skipped and never replaced with made-up data.
 */
export function buildIdeas({
  quotes = [],
  history = new Map(),
  universeSize = IDEA_UNIVERSE.length,
  generatedAt = Date.now(),
} = {}) {
  const buy = [];
  const short = [];
  let scanned = 0;
  for (const quote of quotes) {
    if (!quote?.symbol) continue;
    const series = history instanceof Map ? history.get(quote.symbol) : history?.[quote.symbol];
    const metrics = computeIdeaMetrics(quote, series);
    if (!metrics) continue;
    scanned += 1;
    const buyIdea = buildBuyIdea(quote, metrics);
    if (buyIdea) buy.push(buyIdea);
    const shortIdea = buildShortIdea(quote, metrics);
    if (shortIdea) short.push(shortIdea);
  }
  buy.sort(
    (a, b) =>
      b.score - a.score ||
      (b.metrics.return3M ?? 0) - (a.metrics.return3M ?? 0) ||
      a.symbol.localeCompare(b.symbol)
  );
  short.sort(
    (a, b) =>
      b.score - a.score ||
      (a.metrics.return3M ?? 0) - (b.metrics.return3M ?? 0) ||
      a.symbol.localeCompare(b.symbol)
  );
  return {
    buy: buy.slice(0, IDEA_LIST_LIMIT),
    short: short.slice(0, IDEA_LIST_LIMIT),
    buyCount: buy.length,
    shortCount: short.length,
    listLimit: IDEA_LIST_LIMIT,
    universeSize,
    scanned,
    updatedAt: generatedAt,
    refreshMs: IDEAS_REFRESH_MS,
    shortWarning: SHORT_WARNING,
    disclaimer: IDEAS_DISCLAIMER,
    source: IDEAS_SOURCE,
    rules: { buy: BUY_RULE_TEXT, short: SHORT_RULE_TEXT },
  };
}

function quoteFromOverview(overview) {
  return {
    symbol: overview.symbol,
    name: overview.name || overview.symbol,
    exchange: overview.exchange || '',
    currency: overview.currency || 'USD',
    price: overview.price,
    previousClose: overview.previousClose,
    change: overview.change,
    changePercent: overview.changePercent,
    volume: overview.volume,
    fiftyTwoWeekHigh: overview.fiftyTwoWeekHigh,
    fiftyTwoWeekLow: overview.fiftyTwoWeekLow,
    marketCap: overview.marketCap,
    peRatio: overview.peRatio,
    peBasis: overview.peBasis,
    sharesOutstanding: overview.sharesOutstanding,
    source: overview.source || 'Yahoo Finance',
  };
}

async function mapWithConcurrency(items, limit, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

/**
 * Loads live quotes and daily candles for the scan list.
 * Primary path: one CNBC batch quote plus parallel CNBC daily charts (fast, light on rate limits).
 * Backup path: per-symbol Yahoo-first data (the same functions the stock page uses).
 */
export async function loadIdeaInputs(symbols = IDEA_UNIVERSE) {
  const list = [...symbols];
  const quotes = [];
  const history = new Map();
  let quoteMap = null;
  try {
    quoteMap = await getCnbcIdeaQuotes(list);
  } catch (err) {
    console.warn(`[ideas] Batch quotes failed: ${err.message}. Using per-symbol market data.`);
  }

  if (quoteMap && quoteMap.size > 0) {
    for (const symbol of list) {
      const quote = quoteMap.get(symbol);
      if (quote) quotes.push(quote);
    }
    await mapWithConcurrency(quotes, IDEA_SCAN_CONCURRENCY, async (quote) => {
      let series = null;
      try {
        series = await getCnbcSeries(quote.symbol, '1y');
      } catch {
        series = null;
      }
      const count = series?.closes?.length || 0;
      if (count < 200) {
        try {
          const daily = await getDaily(quote.symbol);
          if ((daily?.closes?.length || 0) > count) series = daily;
        } catch {
          // Keep the shorter CNBC series if Yahoo has no backup data.
        }
      }
      if (series) history.set(quote.symbol, series);
    });
    return { quotes, history };
  }

  await mapWithConcurrency(list, IDEA_FALLBACK_CONCURRENCY, async (symbol) => {
    try {
      const [overview, daily] = await Promise.all([getOverview(symbol), getDaily(symbol)]);
      const price = Number(overview?.price);
      if (!Number.isFinite(price) || price <= 0) return;
      quotes.push(quoteFromOverview(overview));
      if (daily) history.set(symbol, daily);
    } catch {
      // Skip symbols with no data right now.
    }
  });
  quotes.sort((a, b) => list.indexOf(a.symbol) - list.indexOf(b.symbol));
  return { quotes, history };
}

export async function getIdeas() {
  return cached(
    'ideas:v1',
    IDEAS_CACHE_MS,
    async () => {
      const { quotes, history } = await loadIdeaInputs();
      if (!quotes.length) {
        const err = new Error('Market data is unavailable right now. Try again in a moment.');
        err.status = 502;
        throw err;
      }
      const snapshot = buildIdeas({ quotes, history, universeSize: IDEA_UNIVERSE.length });
      if (snapshot.scanned === 0) {
        const err = new Error('Price history is unavailable right now. Try again in a moment.');
        err.status = 502;
        throw err;
      }
      return snapshot;
    },
    { staleMs: 24 * 60 * 60 * 1000, label: 'ideas' }
  );
}
