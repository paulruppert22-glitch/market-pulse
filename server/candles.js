// Shared candle helpers for the Charts tab.
// The 10-second chart is built by splitting each recent 1-minute (or 5-minute) bar into
// 10-second buckets. It is not native 10-second trade data, so charts show a note.

export const MAX_CANDLES = 300;

export const TAIL_TIMEFRAMES = {
  '10s': { seconds: 10, maxLag: 90 },
  '1min': { seconds: 60, maxLag: 180 },
};

export function tailTimeframeConfig(timeframe) {
  return TAIL_TIMEFRAMES[String(timeframe || '').toLowerCase()] || null;
}

/** Keep only the newest candles so a phone never receives a huge series. */
export function capCandles(candles, limit = MAX_CANDLES) {
  if (!Array.isArray(candles)) return [];
  const max = Math.max(1, Math.trunc(Number.isFinite(limit) ? limit : MAX_CANDLES));
  return candles.length > max ? candles.slice(-max) : candles.slice();
}

function round(value) {
  return Math.round(value * 1e8) / 1e8;
}

function cleanBars(bars) {
  if (!Array.isArray(bars)) return [];
  return bars.filter(
    (bar) =>
      bar &&
      Number.isFinite(bar.t) &&
      Number.isFinite(bar.o) &&
      Number.isFinite(bar.h) &&
      Number.isFinite(bar.l) &&
      Number.isFinite(bar.c)
  );
}

/**
 * Split one source bar into smaller buckets by moving linearly from open to close.
 * The parent bar's high, low, first open, last close and total volume are kept:
 * summed back together, the buckets rebuild the source bar exactly.
 */
export function splitBarIntoBuckets(bar, sourceSeconds, bucketSeconds = 10) {
  const steps = Math.max(1, Math.round(sourceSeconds / bucketSeconds));
  const open = bar.o;
  const close = bar.c;
  const high = Math.max(Number.isFinite(bar.h) ? bar.h : close, open, close);
  const low = Math.min(Number.isFinite(bar.l) ? bar.l : close, open, close);
  const volume = Number.isFinite(bar.v) ? bar.v : 0;
  const start = Math.floor(bar.t / bucketSeconds) * bucketSeconds;
  const rising = close >= open;
  const perVolume = volume / steps;
  const buckets = [];

  for (let i = 0; i < steps; i += 1) {
    const a = open + ((close - open) * i) / steps;
    const b = open + ((close - open) * (i + 1)) / steps;
    let hi = Math.max(a, b);
    let lo = Math.min(a, b);
    if (rising) {
      if (i === 0 && low < lo) lo = low;
      if (i === steps - 1 && high > hi) hi = high;
    } else {
      if (i === 0 && high > hi) hi = high;
      if (i === steps - 1 && low < lo) lo = low;
    }
    const v = i === steps - 1 ? volume - perVolume * (steps - 1) : perVolume;
    buckets.push({
      t: start + i * bucketSeconds,
      o: round(a),
      h: round(hi),
      l: round(lo),
      c: round(b),
      v: round(v),
    });
  }
  return buckets;
}

/**
 * Build bucket candles from recent bars (for example 1-minute bars into 10-second candles).
 * Only the last `limit` buckets are kept.
 */
export function resampleIntoSubBuckets(bars, sourceSeconds, bucketSeconds = 10, limit = MAX_CANDLES) {
  const steps = Math.max(1, Math.round(sourceSeconds / bucketSeconds));
  const clean = cleanBars(bars);
  if (!clean.length) return [];
  const neededBars = Math.max(1, Math.ceil(limit / steps));
  const recent = clean.slice(-neededBars);
  const buckets = [];
  for (const bar of recent) {
    const pieces = splitBarIntoBuckets(bar, sourceSeconds, bucketSeconds);
    for (const piece of pieces) buckets.push(piece);
  }
  return capCandles(buckets, limit);
}

export function latestBucket(timeSeconds, bucketSeconds) {
  return Math.floor(timeSeconds / bucketSeconds) * bucketSeconds;
}

/**
 * Merge a live quote into the last candle of a series.
 * - Same bucket: update close and stretch high/low.
 * - New bucket while the market is open: append one fresh candle (the full series reload corrects it).
 * - Market closed or a stale feed: leave the last candle as it is.
 */
export function applyLatestQuote(series, quote, timeframe, nowSeconds = Math.floor(Date.now() / 1000)) {
  const key = String(timeframe || '').toLowerCase();
  const config = tailTimeframeConfig(key);
  if (!config) {
    const err = new Error('Latest candle refresh is supported for 10s and 1min timeframes.');
    err.status = 400;
    throw err;
  }
  const candles = Array.isArray(series?.candles) ? series.candles : [];
  const lastCandle = candles[candles.length - 1] || null;
  const quotePrice = Number(quote?.price);
  const price = Number.isFinite(quotePrice) && quotePrice > 0 ? quotePrice : series?.last;
  const marketState = String(quote?.marketState || '');
  const active = marketState === 'Market open' || marketState === '24/7';
  const updatedAt = Math.floor(nowSeconds);
  const bucket = latestBucket(updatedAt, config.seconds);

  if (!lastCandle) {
    return { candle: null, appended: false, active, marketState, last: price, bucketSeconds: config.seconds, updatedAt };
  }

  let candle = { ...lastCandle };
  let appended = false;

  if (active && Number.isFinite(price)) {
    if (bucket <= lastCandle.t) {
      candle = {
        ...lastCandle,
        c: price,
        h: Math.max(lastCandle.h, price, lastCandle.o),
        l: Math.min(lastCandle.l, price, lastCandle.o),
      };
    } else if (updatedAt - lastCandle.t <= config.maxLag) {
      candle = {
        t: bucket,
        o: lastCandle.c,
        h: Math.max(lastCandle.c, price),
        l: Math.min(lastCandle.c, price),
        c: price,
        v: 0,
      };
      appended = true;
    }
  }

  return {
    candle,
    appended,
    active,
    marketState,
    last: Number.isFinite(price) ? price : series?.last,
    bucketSeconds: config.seconds,
    updatedAt,
  };
}
