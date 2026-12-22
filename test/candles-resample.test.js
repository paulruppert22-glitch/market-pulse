import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CANDLES,
  applyLatestQuote,
  capCandles,
  latestBucket,
  resampleIntoSubBuckets,
  splitBarIntoBuckets,
  tailTimeframeConfig,
} from '../server/candles.js';

function closeTo(actual, expected, epsilon = 1e-6, label = '') {
  assert.equal(typeof actual, 'number', `${label} should be a number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: expected ${expected}, got ${actual}`);
}

function minuteBars(count, start = Date.UTC(2026, 11, 21, 14, 30) / 1000) {
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const o = 100 + i;
    bars.push({ t: start + i * 60, o, h: o + 2, l: o - 2, c: o + 1, v: 600 + i });
  }
  return bars;
}

function aggregate(buckets) {
  return {
    t: buckets[0].t,
    o: buckets[0].o,
    h: Math.max(...buckets.map((bar) => bar.h)),
    l: Math.min(...buckets.map((bar) => bar.l)),
    c: buckets[buckets.length - 1].c,
    v: buckets.reduce((sum, bar) => sum + bar.v, 0),
  };
}

test('10-second candle resampling and cap', async (t) => {
  await t.test('splits one 1-minute bar into six 10-second candles that rebuild the parent bar', () => {
    const bar = { t: Date.UTC(2026, 11, 21, 14, 30) / 1000, o: 100, h: 104, l: 97, c: 103, v: 600 };
    const buckets = splitBarIntoBuckets(bar, 60, 10);
    assert.equal(buckets.length, 6);
    assert.deepEqual(
      buckets.map((item) => item.t - bar.t),
      [0, 10, 20, 30, 40, 50]
    );
    for (const item of buckets) {
      assert.equal(item.t % 10, 0, 'bucket start is aligned to 10 seconds');
      assert.ok(item.h >= Math.max(item.o, item.c), 'high covers open and close');
      assert.ok(item.l <= Math.min(item.o, item.c), 'low covers open and close');
      assert.ok(item.h >= item.l);
      assert.ok(item.h <= bar.h && item.l >= bar.l, 'bucket stays inside the parent range');
    }
    const rebuilt = aggregate(buckets);
    assert.equal(rebuilt.o, bar.o);
    assert.equal(rebuilt.c, bar.c);
    assert.equal(rebuilt.h, bar.h);
    assert.equal(rebuilt.l, bar.l);
    closeTo(rebuilt.v, bar.v, 1e-6, 'volume');
    closeTo(buckets[0].o, 100, 1e-9, 'first open');
    closeTo(buckets[0].c, 100.5, 1e-9, 'first close');
    closeTo(buckets[5].c, 103, 1e-9, 'last close');
    closeTo(buckets[0].v, 100, 1e-9, 'volume per bucket');
    assert.equal(buckets[0].l, 97, 'falling low is placed in the first bucket of a rising bar');
    assert.equal(buckets[5].h, 104, 'rising high is placed in the last bucket of a rising bar');
  });

  await t.test('handles falling and flat bars and keeps exact open, close, high, low and volume', () => {
    const falling = { t: 1797000000, o: 50, h: 52, l: 46, c: 47, v: 90 };
    const fallingBuckets = splitBarIntoBuckets(falling, 60, 10);
    assert.equal(fallingBuckets.length, 6);
    assert.equal(fallingBuckets[0].h, 52);
    assert.equal(fallingBuckets[5].l, 46);
    const rebuilt = aggregate(fallingBuckets);
    assert.equal(rebuilt.o, 50);
    assert.equal(rebuilt.c, 47);
    assert.equal(rebuilt.h, 52);
    assert.equal(rebuilt.l, 46);
    closeTo(rebuilt.v, 90, 1e-6, 'falling volume');

    const flat = { t: 1797000000, o: 20, h: 21, l: 19, c: 20, v: 0 };
    const flatBuckets = splitBarIntoBuckets(flat, 60, 10);
    assert.equal(flatBuckets.length, 6);
    for (const item of flatBuckets) {
      assert.equal(item.o, 20);
      assert.equal(item.c, 20);
      assert.equal(item.v, 0);
    }
    const flatRebuilt = aggregate(flatBuckets);
    assert.equal(flatRebuilt.h, 21);
    assert.equal(flatRebuilt.l, 19);
  });

  await t.test('resamples 5-minute bars into 30 ten-second buckets each', () => {
    const start = Date.UTC(2026, 11, 21, 14, 30) / 1000;
    const bar = { t: start, o: 10, h: 12, l: 9, c: 11, v: 300 };
    const buckets = splitBarIntoBuckets(bar, 300, 10);
    assert.equal(buckets.length, 30);
    assert.equal(buckets[0].t, start);
    assert.equal(buckets[29].t, start + 290);
    const rebuilt = aggregate(buckets);
    assert.equal(rebuilt.o, 10);
    assert.equal(rebuilt.c, 11);
    assert.equal(rebuilt.h, 12);
    assert.equal(rebuilt.l, 9);
    closeTo(rebuilt.v, 300, 1e-6, '5-minute volume');
  });

  await t.test('caps 10-second candles at the newest 300 (50 recent 1-minute bars)', () => {
    const bars = minuteBars(80);
    const buckets = resampleIntoSubBuckets(bars, 60, 10);
    assert.equal(MAX_CANDLES, 300);
    assert.equal(buckets.length, 300);
    // The last 50 one-minute bars (index 30..79) make 300 ten-second candles.
    assert.equal(buckets[0].t, bars[30].t);
    assert.equal(buckets[buckets.length - 1].t, bars[79].t + 50);
    assert.equal(buckets[0].o, bars[30].o);
    assert.equal(buckets[buckets.length - 1].c, bars[79].c);
    for (let i = 1; i < buckets.length; i += 1) {
      assert.equal(buckets[i].t - buckets[i - 1].t, 10, 'buckets are 10 seconds apart');
    }
    // The first kept bar's six buckets still rebuild that whole parent bar.
    const firstParent = aggregate(buckets.slice(0, 6));
    assert.equal(firstParent.o, bars[30].o);
    assert.equal(firstParent.c, bars[30].c);
    assert.equal(firstParent.h, bars[30].h);
    assert.equal(firstParent.l, bars[30].l);
    closeTo(firstParent.v, bars[30].v, 1e-6, 'first kept parent volume');
  });

  await t.test('caps 5-minute bars at 10 bars (300 buckets) and supports a custom limit', () => {
    const start = Date.UTC(2026, 11, 21, 14, 30) / 1000;
    const bars = Array.from({ length: 12 }, (_, i) => ({
      t: start + i * 300,
      o: 50 + i,
      h: 51 + i,
      l: 49 + i,
      c: 50.5 + i,
      v: 1000,
    }));
    const buckets = resampleIntoSubBuckets(bars, 300, 10);
    assert.equal(buckets.length, 300);
    assert.equal(buckets[0].t, bars[2].t);
    assert.equal(buckets[buckets.length - 1].t, bars[11].t + 290);
    assert.equal(buckets[0].o, bars[2].o);
    assert.equal(buckets[buckets.length - 1].c, bars[11].c);
    const small = resampleIntoSubBuckets(bars, 300, 10, 42);
    assert.equal(small.length, 42);
    assert.equal(small[small.length - 1].t, bars[11].t + 290);
    assert.equal(resampleIntoSubBuckets([], 60, 10).length, 0);
    assert.equal(resampleIntoSubBuckets(null, 60, 10).length, 0);
  });

  await t.test('capCandles keeps the newest entries and returns a safe copy', () => {
    const candles = Array.from({ length: 420 }, (_, i) => ({ t: i * 10 }));
    const capped = capCandles(candles);
    assert.equal(capped.length, 300);
    assert.equal(capped[0].t, 120 * 10);
    assert.equal(capped[capped.length - 1].t, 419 * 10);
    assert.notEqual(capped, candles);
    assert.equal(candles.length, 420, 'input is not changed');
    const small = [{ t: 1 }, { t: 2 }];
    assert.deepEqual(capCandles(small), small);
    assert.notEqual(capCandles(small), small);
    assert.equal(capCandles(candles, 50).length, 50);
    assert.equal(capCandles(candles, 50)[0].t, 370 * 10);
    assert.deepEqual(capCandles(null), []);
    assert.equal(latestBucket(1797000019, 10), 1797000010);
    assert.deepEqual(tailTimeframeConfig('10s'), { seconds: 10, maxLag: 90 });
    assert.equal(tailTimeframeConfig('1d'), null);
  });

  await t.test('applyLatestQuote patches the last candle or appends one only when the market is active', () => {
    const series = {
      last: 10.5,
      previousClose: 9,
      candles: [
        { t: 990, o: 9.5, h: 10, l: 9.4, c: 10, v: 40 },
        { t: 1000, o: 10, h: 11, l: 9, c: 10.5, v: 50 },
      ],
    };

    // Closed market: candle stays untouched.
    const closed = applyLatestQuote(series, { price: 10.6, marketState: 'Market closed' }, '10s', 1012);
    assert.equal(closed.active, false);
    assert.equal(closed.appended, false);
    assert.deepEqual(closed.candle, series.candles[1]);
    assert.equal(closed.last, 10.6);

    // Open market, same 10-second bucket: update close and stretch high/low.
    const sameBucket = applyLatestQuote(series, { price: 11.4, marketState: 'Market open' }, '10s', 1007);
    assert.equal(sameBucket.active, true);
    assert.equal(sameBucket.appended, false);
    assert.deepEqual(sameBucket.candle, { t: 1000, o: 10, h: 11.4, l: 9, c: 11.4, v: 50 });
    const lower = applyLatestQuote(series, { price: 8.25, marketState: 'Market open' }, '10s', 1007);
    assert.deepEqual(lower.candle, { t: 1000, o: 10, h: 11, l: 8.25, c: 8.25, v: 50 });
    assert.equal(lower.last, 8.25);

    // Open market, next bucket: append one candle that starts at the previous close.
    const nextBucket = applyLatestQuote(series, { price: 12, marketState: 'Market open' }, '10s', 1013);
    assert.equal(nextBucket.appended, true);
    assert.deepEqual(nextBucket.candle, { t: 1010, o: 10.5, h: 12, l: 10.5, c: 12, v: 0 });
    assert.equal(nextBucket.last, 12);
    assert.equal(series.candles.length, 2, 'the input series is not changed');

    // Crypto trades around the clock.
    const crypto = applyLatestQuote(series, { price: 10.2, marketState: '24/7' }, '10s', 1012);
    assert.equal(crypto.active, true);
    assert.equal(crypto.appended, true);
    assert.equal(crypto.candle.t, 1010);

    // Stale feed: do not invent candles far past the last real bar.
    const stale = applyLatestQuote(series, { price: 12, marketState: 'Market open' }, '10s', 1200);
    assert.equal(stale.active, true);
    assert.equal(stale.appended, false);
    assert.deepEqual(stale.candle, series.candles[1]);

    // One-minute refresh uses 60-second buckets.
    const minuteSeries = { ...series, candles: [{ t: 960, o: 10, h: 11, l: 9, c: 10.5, v: 50 }] };
    const minuteAppend = applyLatestQuote(minuteSeries, { price: 11, marketState: 'Market open' }, '1min', 1021);
    assert.equal(minuteAppend.appended, true);
    assert.equal(minuteAppend.candle.t, 1020);
    assert.equal(minuteAppend.bucketSeconds, 60);
    const minuteSame = applyLatestQuote(minuteSeries, { price: 10.8, marketState: 'Market open' }, '1min', 1005);
    assert.equal(minuteSame.appended, false);
    assert.equal(minuteSame.candle.c, 10.8);

    // Missing quote falls back to the series price.
    const noQuote = applyLatestQuote(series, null, '1min', 1005);
    assert.equal(noQuote.active, false);
    assert.equal(noQuote.last, 10.5);
    assert.deepEqual(noQuote.candle, series.candles[1]);

    // Empty series and unsupported timeframe.
    const empty = applyLatestQuote({ last: 5, candles: [] }, { price: 5, marketState: 'Market open' }, '10s', 1005);
    assert.equal(empty.candle, null);
    assert.equal(empty.appended, false);
    assert.throws(() => applyLatestQuote(series, null, '5m', 1005), (err) => err.status === 400);
  });
});
