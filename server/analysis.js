import { cached } from './cache.js';
import { getQuote, getDaily } from './yahoo.js';
import {
  sma,
  rsi as rsiSeries,
  macd as macdSeries,
  atr as atrSeries,
  lastFinite,
  averageLast,
  findSupportResistance,
} from './indicators.js';

const DISCLAIMER = 'For information only. This is not financial advice.';

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function sign(value) {
  if (!Number.isFinite(value)) return 0;
  if (value > 0) return 1;
  if (value < 0) return -1;
  return 0;
}

function fmtMoney(value) {
  if (!Number.isFinite(value)) return 'N/A';
  const digits = Math.abs(value) >= 1 ? 2 : 4;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function fmtSignedPercent(value) {
  if (!Number.isFinite(value)) return 'N/A';
  const signText = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${signText}${Math.abs(value).toFixed(1)}%`;
}

function fmtNumber(value, digits = 2) {
  if (!Number.isFinite(value)) return 'N/A';
  return value.toFixed(digits);
}

function fmtCompact(value) {
  if (!Number.isFinite(value)) return 'N/A';
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${(value / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return value.toFixed(0);
}

function toneFromScore(scoreValue, threshold = 0.15) {
  if (scoreValue > threshold) return 'positive';
  if (scoreValue < -threshold) return 'negative';
  return 'neutral';
}

function signalFromScore(score) {
  if (score >= 70) return 'Strong Buy';
  if (score >= 58) return 'Buy';
  if (score >= 43) return 'Hold';
  if (score >= 30) return 'Sell';
  return 'Strong Sell';
}

export function computeAnalysis({ quote, daily }) {
  const closes = daily?.closes || [];
  const highs = daily?.highs || [];
  const lows = daily?.lows || [];
  const volumes = daily?.volumes || [];
  const timestamps = daily?.timestamps || [];

  if (closes.length < 30) {
    throw new Error('Not enough price history to build an analysis for this symbol.');
  }

  const price = Number(quote.price);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error('No current price is available for this symbol.');
  }

  const sma20Series = sma(closes, 20);
  const sma50Series = sma(closes, 50);
  const sma200Series = sma(closes, 200);
  const sma20 = lastFinite(sma20Series);
  const sma50 = lastFinite(sma50Series);
  const sma200 = lastFinite(sma200Series);

  const rsiValues = rsiSeries(closes, 14);
  const rsi14 = lastFinite(rsiValues);
  const rsiPrev = rsiValues.length >= 2 && Number.isFinite(rsiValues[rsiValues.length - 2]) ? rsiValues[rsiValues.length - 2] : null;

  const macdValues = macdSeries(closes, 12, 26, 9);
  const macdLine = lastFinite(macdValues.line);
  const macdSignal = lastFinite(macdValues.signal);
  const macdHistogram = lastFinite(macdValues.histogram);
  const prevHistogram = (() => {
    const arr = macdValues.histogram;
    for (let i = arr.length - 2; i >= 0; i -= 1) {
      if (Number.isFinite(arr[i])) return arr[i];
    }
    return null;
  })();

  const atrValues = atrSeries(highs, lows, closes, 14);
  const atr14 = lastFinite(atrValues);
  const atrPercent = Number.isFinite(atr14) && price ? (atr14 / price) * 100 : null;

  const returnFromBars = (count) => {
    if (closes.length <= count) return null;
    const base = closes[closes.length - 1 - count];
    if (!Number.isFinite(base) || base === 0) return null;
    return ((price / base) - 1) * 100;
  };
  const return1M = returnFromBars(21);
  const return3M = returnFromBars(63);
  const return1Y = closes.length > 5 ? ((price / closes[0]) - 1) * 100 : null;

  const volumeAvg10 = averageLast(volumes, 10);
  const volumeAvg50 = averageLast(volumes, 50);
  const volumeAvg30 = averageLast(volumes, 30);
  const volumeRatio = volumeAvg10 != null && volumeAvg50 != null && volumeAvg50 > 0 ? volumeAvg10 / volumeAvg50 : null;

  const fiftyTwoWeekHigh = Number.isFinite(quote.fiftyTwoWeekHigh) ? quote.fiftyTwoWeekHigh : Math.max(...highs);
  const fiftyTwoWeekLow = Number.isFinite(quote.fiftyTwoWeekLow) ? quote.fiftyTwoWeekLow : Math.min(...lows);
  const rangeSpan = fiftyTwoWeekHigh - fiftyTwoWeekLow;
  const rangePosition = rangeSpan > 0 ? clamp(((price - fiftyTwoWeekLow) / rangeSpan) * 100, 0, 100) : 50;
  const belowHighPercent = fiftyTwoWeekHigh > 0 ? ((fiftyTwoWeekHigh - price) / fiftyTwoWeekHigh) * 100 : null;
  const aboveLowPercent = fiftyTwoWeekLow > 0 ? ((price - fiftyTwoWeekLow) / fiftyTwoWeekLow) * 100 : null;

  const { support, resistance } = findSupportResistance(highs, lows, price);
  const upsideToResistance = resistance != null ? ((resistance - price) / price) * 100 : null;
  const downsideToSupport = support != null ? ((price - support) / price) * 100 : null;

  // ---- Scoring: every component is in [-1, +1], then mapped to 0..100. ----
  const components = [];
  const add = (group, weight, score, available = true) => {
    if (!available || !Number.isFinite(score)) return;
    components.push({ group, weight, score: clamp(score, -1, 1) });
  };

  // Trend, 28 points.
  add('trend', 4, sign(price - sma20), sma20 != null);
  add('trend', 4, sign(price - sma50), sma50 != null);
  add('trend', 5, sign(sma20 - sma50), sma20 != null && sma50 != null);
  add('trend', 7, sign(price - sma200), sma200 != null);
  add('trend', 8, sign(sma50 - sma200), sma50 != null && sma200 != null);

  // Momentum, 24 points.
  let rsiScore = 0;
  if (rsi14 != null) {
    if (rsi14 > 80) rsiScore = -0.4;
    else if (rsi14 >= 70) rsiScore = 0.25;
    else if (rsi14 >= 55) rsiScore = 0.9;
    else if (rsi14 >= 45) rsiScore = 0;
    else if (rsi14 >= 30) rsiScore = -0.6;
    else rsiScore = -0.8;
  }
  add('momentum', 6, rsiScore, rsi14 != null);
  add('momentum', 6, sign(macdLine - macdSignal), macdLine != null && macdSignal != null);
  add('momentum', 4, sign(macdLine) * 0.75, macdLine != null);
  add('momentum', 4, clamp((return1M ?? 0) / 5, -1, 1), return1M != null);
  add('momentum', 4, clamp((return3M ?? 0) / 12, -1, 1), return3M != null);

  // Volume trend, 14 points.
  let volumeScore = 0;
  if (volumeRatio != null) {
    const expansion = clamp((volumeRatio - 1) / 0.3, -1, 1);
    const priceDirection = (return1M ?? 0) >= 0 ? 1 : -1;
    volumeScore = expansion * priceDirection * 0.7 + priceDirection * 0.3;
    volumeScore = clamp(volumeScore, -1, 1);
  }
  add('volume', 14, volumeScore, volumeRatio != null);

  // Volatility / stability, 10 points.
  let volatilityScore = 0;
  if (atrPercent != null) {
    if (atrPercent <= 1.5) volatilityScore = 0.6;
    else if (atrPercent <= 2.5) volatilityScore = 0.4;
    else if (atrPercent <= 4) volatilityScore = 0.1;
    else if (atrPercent <= 6) volatilityScore = -0.3;
    else volatilityScore = -0.7;
  }
  add('volatility', 10, volatilityScore, atrPercent != null);

  // 52-week range position, 10 points.
  const rangeScore = clamp((rangePosition - 50) / 35, -1, 1);
  add('range', 10, rangeScore);

  // Support / resistance balance, 14 points.
  let levelsScore = 0;
  let riskReward = null;
  if (upsideToResistance != null && downsideToSupport != null && downsideToSupport > 0.05) {
    riskReward = upsideToResistance / downsideToSupport;
    levelsScore = clamp((riskReward - 1) / 1.25, -1, 1);
  } else if (upsideToResistance == null && downsideToSupport != null) {
    levelsScore = 0.55; // At the top of the range: no overhead resistance in the last year.
  } else if (upsideToResistance != null && downsideToSupport == null) {
    levelsScore = -0.75; // At the bottom of the range: no support in the last year.
  }
  add('levels', 14, levelsScore, support != null || resistance != null);

  const totalWeight = components.reduce((sum, item) => sum + item.weight, 0);
  const weightedSum = components.reduce((sum, item) => sum + item.weight * ((item.score + 1) / 2), 0);
  const score = totalWeight > 0 ? Math.round(clamp((weightedSum / totalWeight) * 100, 0, 100)) : 50;
  const signal = signalFromScore(score);

  const groupScore = (group) => {
    const items = components.filter((item) => item.group === group);
    const weight = items.reduce((sum, item) => sum + item.weight, 0);
    if (!weight) return 0;
    return items.reduce((sum, item) => sum + item.score * item.weight, 0) / weight;
  };
  const trendGroup = groupScore('trend');
  const momentumGroup = groupScore('momentum');
  const volumeGroup = groupScore('volume');
  const levelsGroup = groupScore('levels');

  let posWeight = 0;
  let negWeight = 0;
  for (const item of components) {
    if (item.score > 0.15) posWeight += item.weight;
    else if (item.score < -0.15) negWeight += item.weight;
  }
  const agreement = totalWeight > 0 ? (Math.max(posWeight, negWeight) / totalWeight) * 100 : 0;
  const completeness = clamp(totalWeight, 0, 100);
  const confidenceScore = Math.round(agreement * 0.7 + completeness * 0.3);
  const confidence = confidenceScore >= 70 ? 'High' : confidenceScore >= 55 ? 'Medium' : 'Low';

  // ---- Risk classification ----
  let riskLevel = 'Moderate';
  let riskWord = 'moderate';
  if (atrPercent != null) {
    if (atrPercent < 2) {
      riskLevel = 'Low';
      riskWord = 'low';
    } else if (atrPercent < 3.5) {
      riskLevel = 'Moderate';
      riskWord = 'moderate';
    } else if (atrPercent < 6) {
      riskLevel = 'High';
      riskWord = 'high';
    } else {
      riskLevel = 'Very high';
      riskWord = 'very high';
    }
  }
  if (rsi14 != null && (rsi14 > 80 || rsi14 < 20) && (riskLevel === 'Low' || riskLevel === 'Moderate')) {
    riskLevel = riskLevel === 'Low' ? 'Moderate' : 'High';
  }

  // ---- Plain-English reasons ----
  const reasons = [];

  // 1. Trend
  if (sma20 != null || sma50 != null || sma200 != null) {
    const averages = [
      sma20 != null ? `20-day ${fmtMoney(sma20)}` : null,
      sma50 != null ? `50-day ${fmtMoney(sma50)}` : null,
      sma200 != null ? `200-day ${fmtMoney(sma200)}` : null,
    ].filter(Boolean);
    const availableAverages = [sma20, sma50, sma200].filter((v) => v != null);
    const aboveCount = availableAverages.filter((v) => price > v).length;
    let text;
    if (aboveCount === availableAverages.length) {
      text = `Price (${fmtMoney(price)}) is above all of its key averages: ${averages.join(', ')}.`;
    } else if (aboveCount === 0) {
      text = `Price (${fmtMoney(price)}) is below all of its key averages: ${averages.join(', ')}.`;
    } else {
      text = `Price (${fmtMoney(price)}) is above ${aboveCount} of ${availableAverages.length} key averages (${averages.join(', ')}).`;
    }
    if (sma20 != null && sma50 != null) {
      text += sma20 >= sma50 ? ' The 20-day average is above the 50-day average.' : ' The 20-day average is below the 50-day average.';
    }
    if (sma50 != null && sma200 != null) {
      text += sma50 >= sma200 ? ' The 50-day is above the 200-day.' : ' The 50-day is below the 200-day.';
    }
    if (availableAverages.length < 3) {
      text += ' There is not enough history for every average, so the trend score uses fewer checks.';
    }
    reasons.push({ category: 'Trend', tone: toneFromScore(trendGroup), text });
  }

  // 2. RSI
  if (rsi14 != null) {
    let text;
    if (rsi14 > 80) {
      text = `RSI (14) is ${rsi14.toFixed(1)}. That is far above 70, so the stock is very overbought and stretched.`;
    } else if (rsi14 >= 70) {
      text = `RSI (14) is ${rsi14.toFixed(1)}. That is above 70 (overbought), showing strong buying that may be near a pause.`;
    } else if (rsi14 >= 55) {
      text = `RSI (14) is ${rsi14.toFixed(1)}. That is in the healthy 55–70 zone, with buying in control and room before 70.`;
    } else if (rsi14 >= 45) {
      text = `RSI (14) is ${rsi14.toFixed(1)}. That is neutral, with buyers and sellers fairly balanced.`;
    } else if (rsi14 >= 30) {
      text = `RSI (14) is ${rsi14.toFixed(1)}. That is below 45, which shows weak momentum.`;
    } else {
      text = `RSI (14) is ${rsi14.toFixed(1)}. That is below 30 (oversold), so a short bounce is possible, but the trend is weak.`;
    }
    reasons.push({ category: 'Momentum · RSI', tone: toneFromScore(rsiScore), text });
  }

  // 3. MACD
  if (macdLine != null && macdSignal != null) {
    const aboveSignal = macdLine >= macdSignal;
    const aboveZero = macdLine >= 0;
    const histRising = macdHistogram != null && prevHistogram != null && macdHistogram > prevHistogram;
    const macdTone = toneFromScore((sign(macdLine - macdSignal) * 0.75 + sign(macdLine) * 0.25));
    const direction = aboveSignal && aboveZero
      ? 'positive'
      : !aboveSignal && !aboveZero
        ? 'negative'
        : 'mixed';
    let text = `MACD is ${fmtNumber(macdLine)}, ${aboveSignal ? 'above' : 'below'} its signal line (${fmtNumber(macdSignal)}) and ${aboveZero ? 'above' : 'below'} zero. Short-term momentum is ${direction}.`;
    if (macdHistogram != null && prevHistogram != null) {
      text += histRising ? ' The histogram is rising.' : ' The histogram is falling.';
    }
    reasons.push({ category: 'Momentum · MACD', tone: macdTone, text });
  }

  // 4. Returns
  if (return1M != null || return3M != null) {
    const parts = [];
    if (return1M != null) parts.push(`${fmtSignedPercent(return1M)} over the last month`);
    if (return3M != null) parts.push(`${fmtSignedPercent(return3M)} over three months`);
    const returnsTone =
      return1M != null && return3M != null
        ? return1M > 0 && return3M > 0
          ? 'positive'
          : return1M < 0 && return3M < 0
            ? 'negative'
            : 'neutral'
        : return1M != null
          ? toneFromScore(return1M / 5)
          : toneFromScore(return3M / 12);
    reasons.push({
      category: 'Momentum · Returns',
      tone: returnsTone,
      text: `Price is ${parts.join(' and ')}.`,
    });
  }

  // 5. Volume
  if (volumeRatio != null) {
    const rising = volumeRatio > 1.08;
    const fading = volumeRatio < 0.92;
    let confirmText;
    if (rising) {
      confirmText = (return1M ?? 0) >= 0
        ? 'Volume is rising while price rises, which supports the move.'
        : 'Volume is rising while price falls, which adds selling pressure.';
    } else if (fading) {
      confirmText = (return1M ?? 0) >= 0
        ? 'Volume is fading while price rises, so the move has weaker participation.'
        : 'Volume is fading while price falls, which suggests less panic selling.';
    } else {
      confirmText = 'Volume is roughly steady, so it gives little extra signal.';
    }
    reasons.push({
      category: 'Volume trend',
      tone: toneFromScore(volumeGroup),
      text: `10-day average volume (${fmtCompact(volumeAvg10)}) is ${volumeRatio.toFixed(2)}× the 50-day average (${fmtCompact(volumeAvg50)}). ${confirmText}`,
    });
  } else {
    reasons.push({
      category: 'Volume trend',
      tone: 'neutral',
      text: 'Volume data is not available for this symbol, so volume was not scored.',
    });
  }

  // 6. Volatility
  if (atr14 != null && atrPercent != null) {
    reasons.push({
      category: 'Volatility',
      tone: 'neutral',
      text: `ATR (14) is ${fmtMoney(atr14)} a day, about ${atrPercent.toFixed(1)}% of the price. Typical daily swings are ${riskWord} for this symbol.`,
    });
  }

  // 7. Support and resistance
  if (support != null && resistance != null) {
    const rrText =
      riskReward != null && riskReward >= 1.5
        ? 'There is more room to resistance than to support.'
        : riskReward != null && riskReward < 0.8
          ? 'Resistance is closer than support.'
          : 'The two levels are fairly balanced.';
    reasons.push({
      category: 'Support & resistance',
      tone: toneFromScore(levelsGroup),
      text: `Nearest support is ${fmtMoney(support)} (${downsideToSupport.toFixed(1)}% below). Nearest resistance is ${fmtMoney(resistance)} (${upsideToResistance.toFixed(1)}% above). ${rrText}`,
    });
  } else if (resistance == null && support != null) {
    reasons.push({
      category: 'Support & resistance',
      tone: toneFromScore(levelsGroup),
      text: `Nearest support is ${fmtMoney(support)} (${downsideToSupport.toFixed(1)}% below). The price is at its 52-week high, so there is no overhead resistance in the last year.`,
    });
  } else if (support == null && resistance != null) {
    reasons.push({
      category: 'Support & resistance',
      tone: toneFromScore(levelsGroup),
      text: `Nearest resistance is ${fmtMoney(resistance)} (${upsideToResistance.toFixed(1)}% above). The price is at its 52-week low, so there is no support level below it in the last year.`,
    });
  } else {
    reasons.push({
      category: 'Support & resistance',
      tone: 'neutral',
      text: 'No clear support or resistance level was found in the last year of trading.',
    });
  }

  // 8. 52-week range
  let rangeText = `The 52-week range is ${fmtMoney(fiftyTwoWeekLow)} to ${fmtMoney(fiftyTwoWeekHigh)}. At ${fmtMoney(price)}, the price sits ${rangePosition.toFixed(0)}% up that range`;
  if (belowHighPercent != null && belowHighPercent <= 0.5) {
    rangeText += ' and is at or very near its 52-week high.';
  } else if (belowHighPercent != null) {
    rangeText += `, ${belowHighPercent.toFixed(1)}% below the high`;
    if (aboveLowPercent != null) rangeText += ` and ${aboveLowPercent.toFixed(1)}% above the low`;
    rangeText += '.';
  } else {
    rangeText += '.';
  }
  reasons.push({ category: '52-week range', tone: toneFromScore(rangeScore), text: rangeText });

  // ---- Summary and risk note ----
  const trendWord = trendGroup > 0.3 ? 'rising' : trendGroup < -0.3 ? 'falling' : 'mixed';
  const momentumWord = momentumGroup > 0.3 ? 'strong' : momentumGroup < -0.3 ? 'weak' : 'mixed';
  const summary = `The trend is ${trendWord} and momentum is ${momentumWord}. The model score is ${score} out of 100, which gives a ${signal} signal with ${confidence.toLowerCase()} confidence.`;

  const riskParts = [];
  if (atrPercent != null && atr14 != null) {
    riskParts.push(`ATR (14) is ${fmtMoney(atr14)}, or ${atrPercent.toFixed(1)}% of the price, so typical daily swings are ${riskWord}.`);
  }
  if (rsi14 != null && rsi14 >= 70) {
    riskParts.push(`RSI is ${rsi14.toFixed(1)} (overbought), so a pullback is possible.`);
  } else if (rsi14 != null && rsi14 <= 30) {
    riskParts.push(`RSI is ${rsi14.toFixed(1)} (oversold); sharp bounces and further drops are both possible.`);
  }
  if (atrPercent != null && atrPercent >= 4) {
    riskParts.push('Wide daily moves can reach a stop level quickly.');
  }
  if (rangePosition >= 90) {
    riskParts.push('Price is near its 52-week high, so it is close to a prior ceiling.');
  } else if (rangePosition <= 10) {
    riskParts.push('Price is near its 52-week low, so selling pressure may continue.');
  }
  riskParts.push('Prices can gap on news, and past price action does not predict future results.');
  const riskNote = riskParts.join(' ');

  const indicators = {
    sma20,
    sma50,
    sma200,
    rsi14,
    rsiPrevious: rsiPrev,
    macd: macdLine,
    macdSignal,
    macdHistogram,
    atr14,
    atrPercent,
    volumeAvg10,
    volumeAvg50,
    volumeAvg30,
    volumeRatio,
    support,
    resistance,
    upsideToResistance,
    downsideToSupport,
    riskReward,
    fiftyTwoWeekHigh,
    fiftyTwoWeekLow,
    rangePosition,
    belowHighPercent,
    aboveLowPercent,
    return1M,
    return3M,
    return1Y,
    trendScore: Math.round(trendGroup * 100),
    momentumScore: Math.round(momentumGroup * 100),
    volumeScore: Math.round(volumeGroup * 100),
    volatilityScore: Math.round(volatilityScore * 100),
    rangeScore: Math.round(rangeScore * 100),
    levelsScore: Math.round(levelsGroup * 100),
  };

  return {
    symbol: quote.symbol,
    name: quote.name,
    exchange: quote.exchange,
    currency: quote.currency,
    price,
    changePercent: quote.changePercent,
    signal,
    score,
    confidence,
    confidenceScore,
    summary,
    reasons,
    riskNote,
    riskLevel,
    disclaimer: DISCLAIMER,
    indicators,
    generatedAt: Date.now(),
    dataBars: closes.length,
    lastBarTime: timestamps.length ? timestamps[timestamps.length - 1] : null,
    source: 'Market Pulse indicator model',
  };
}

export async function analyzeSymbol(symbol) {
  return cached(
    `analysis:${symbol}`,
    30000,
    async () => {
      const [quote, daily] = await Promise.all([getQuote(symbol), getDaily(symbol)]);
      return computeAnalysis({ quote, daily });
    },
    { staleMs: 20 * 60 * 1000, label: `analysis ${symbol}` }
  );
}
