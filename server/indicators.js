export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  if (!Array.isArray(values) || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (!Array.isArray(values) || values.length < period) return out;
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += values[i];
  let prev = seed / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function rsi(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (!Array.isArray(closes) || closes.length <= period) return out;

  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) gain += delta;
    else loss -= delta;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const toRsi = () => {
    if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
    return 100 - 100 / (1 + avgGain / avgLoss);
  };
  out[period] = toRsi();

  for (let i = period + 1; i < closes.length; i += 1) {
    const delta = closes[i] - closes[i - 1];
    const g = delta > 0 ? delta : 0;
    const l = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = toRsi();
  }
  return out;
}

export function macd(closes, fast = 12, slow = 26, signalPeriod = 9) {
  const fastEma = ema(closes, fast);
  const slowEma = ema(closes, slow);
  const line = closes.map((_, i) =>
    fastEma[i] != null && slowEma[i] != null ? fastEma[i] - slowEma[i] : null
  );
  const start = line.findIndex((v) => v != null);
  const signal = new Array(closes.length).fill(null);
  if (start !== -1) {
    const compact = line.slice(start);
    const signalCompact = ema(compact, signalPeriod);
    for (let i = 0; i < signalCompact.length; i += 1) {
      if (signalCompact[i] != null) signal[start + i] = signalCompact[i];
    }
  }
  const histogram = line.map((v, i) => (v != null && signal[i] != null ? v - signal[i] : null));
  return { line, signal, histogram };
}

export function atr(highs, lows, closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (!Array.isArray(closes) || closes.length <= period) return out;

  const trueRange = new Array(closes.length).fill(null);
  trueRange[0] = highs[0] - lows[0];
  for (let i = 1; i < closes.length; i += 1) {
    trueRange[i] = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
  }

  let sum = 0;
  for (let i = 1; i <= period; i += 1) sum += trueRange[i];
  let prev = sum / period;
  out[period] = prev;
  for (let i = period + 1; i < closes.length; i += 1) {
    prev = (prev * (period - 1) + trueRange[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function lastFinite(series) {
  if (!Array.isArray(series)) return null;
  for (let i = series.length - 1; i >= 0; i -= 1) {
    if (Number.isFinite(series[i])) return series[i];
  }
  return null;
}

export function averageLast(values, count) {
  if (!Array.isArray(values)) return null;
  const slice = values.slice(-count).filter((v) => Number.isFinite(v));
  if (!slice.length) return null;
  return slice.reduce((sum, v) => sum + v, 0) / slice.length;
}

/**
 * Finds the nearest swing-low support below price and swing-high resistance above price.
 * It looks at local pivots from the last 120 daily bars, then falls back to the 20-day range.
 */
export function findSupportResistance(highs, lows, price) {
  const n = highs.length;
  const start = Math.max(0, n - 120);
  const window = 3;
  const swingHighs = [];
  const swingLows = [];

  for (let i = start + window; i < n - window; i += 1) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - window; j <= i + window; j += 1) {
      if (j === i) continue;
      if (highs[j] >= highs[i]) isHigh = false;
      if (lows[j] <= lows[i]) isLow = false;
    }
    if (isHigh) swingHighs.push(highs[i]);
    if (isLow) swingLows.push(lows[i]);
  }

  const lowsBelow = swingLows.filter((v) => v < price * 0.997);
  const highsAbove = swingHighs.filter((v) => v > price * 1.003);
  let support = lowsBelow.length ? Math.max(...lowsBelow) : null;
  let resistance = highsAbove.length ? Math.min(...highsAbove) : null;

  if (support == null) {
    const recentLow = Math.min(...lows.slice(-20));
    if (Number.isFinite(recentLow) && recentLow < price * 0.997) support = recentLow;
  }
  if (resistance == null) {
    const recentHigh = Math.max(...highs.slice(-20));
    if (Number.isFinite(recentHigh) && recentHigh > price * 1.003) resistance = recentHigh;
  }

  return { support, resistance };
}
