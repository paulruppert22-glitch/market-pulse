import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'yahoo');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-push-'));
process.env.DATA_DIR = dataDir;
delete process.env.MARKET_PULSE_DATA_DIR;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;

const originalFetch = globalThis.fetch;
const APPLE_1 = 'https://web.push.apple.com/fixture-apple-1';
const APPLE_2 = 'https://web.push.apple.com/fixture-apple-2';
const CHROME_1 = 'https://fcm.googleapis.com/wp/fixture-chrome-1';
const CHROME_2 = 'https://fcm.googleapis.com/wp/fixture-chrome-2';

function browserKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

function fixtureSubscription(endpoint, keys = browserKeys()) {
  return { endpoint, expirationTime: null, keys };
}

function httpStatus(expectedStatus, pattern) {
  return (err) => {
    assert.equal(err.status, expectedStatus);
    if (pattern) assert.match(err.message, pattern);
    return true;
  };
}

test('Web push: VAPID, subscriptions, delivery, and alert checks', async (t) => {
  const state = await import('../server/state.js');
  const push = await import('../server/push.js');
  const alice = state.createUser({ email: 'alice-push@example.com', passwordHash: 'scrypt$fixture' });
  const userId = alice.id;

  function resetSubscriptions(id = userId) {
    state.mutateState(id, (draft) => {
      draft.pushSubscriptions = [];
    });
  }

  function setUserAlert(id, alert) {
    state.mutateState(id, (draft) => {
      draft.watchlists[0].symbols = ['AAPL'];
      draft.notifications = [];
      draft.alerts = alert ? [alert] : [];
    });
  }

  function alertFixture(id, overrides = {}) {
    return {
      id,
      symbol: 'AAPL',
      type: 'price_above',
      value: 330,
      active: true,
      createdAt: Date.now() - 1000,
      triggeredAt: null,
      triggerCount: 0,
      lastSignal: null,
      lastScore: null,
      lastPrice: null,
      lastChangePercent: null,
      ...overrides,
    };
  }

  function useChartFixture() {
    const chartFixture = fs.readFileSync(path.join(FIXTURE_DIR, 'chart-aapl-1d.json'), 'utf8');
    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.hostname === 'query1.finance.yahoo.com' && url.pathname === '/v8/finance/chart/AAPL') {
        return new Response(chartFixture, { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch in alert test: ${url.href}`);
    };
  }

  t.after(() => {
    push.__setPushTransportForTests(null);
    globalThis.fetch = originalFetch;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await t.test('creates VAPID keys once, stores them privately, and reuses them after reload', async () => {
    resetSubscriptions();
    const config = push.getPushConfig(userId);
    assert.equal(config.enabled, true);
    assert.equal(config.deviceCount, 0);
    assert.match(config.publicKey, /^[A-Za-z0-9_-]{87}$/);
    assert.equal(Buffer.from(config.publicKey, 'base64url').length, 65);

    const vapidFile = path.join(dataDir, 'vapid.json');
    assert.equal(fs.existsSync(vapidFile), true);
    const stored = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
    assert.equal(stored.publicKey, config.publicKey);
    assert.equal(Buffer.from(stored.privateKey, 'base64url').length, 32);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(vapidFile).mode & 0o777, 0o600);
    }

    const stateText = fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8');
    assert.equal(stateText.includes(stored.privateKey), false);
    assert.equal(stateText.includes('"pushSubscriptions"'), true);
    assert.equal(stateText.includes('scrypt$fixture'), true);

    const reloadedPush = await import('../server/push.js?reload=1');
    const reloadedConfig = reloadedPush.getPushConfig(userId);
    assert.equal(reloadedConfig.enabled, true);
    assert.equal(reloadedConfig.publicKey, config.publicKey);
  });

  await t.test('registers, validates, deduplicates, replaces, caps, and removes subscriptions per user', () => {
    resetSubscriptions();

    assert.throws(
      () => push.registerPushSubscription(userId, fixtureSubscription('http://web.push.apple.com/insecure')),
      httpStatus(400, /HTTPS/)
    );
    assert.throws(
      () => push.registerPushSubscription(userId, fixtureSubscription('https://evil.example/push')),
      httpStatus(400, /not supported/)
    );
    assert.throws(
      () => push.registerPushSubscription(userId, { endpoint: APPLE_1, keys: { p256dh: 'short', auth: 'short' } }),
      httpStatus(400, /keys/)
    );
    assert.throws(() => push.registerPushSubscription(userId, null), httpStatus(400, /valid push subscription/));
    assert.equal(state.getState(userId).pushSubscriptions.length, 0);

    const appleKeys = browserKeys();
    const first = push.registerPushSubscription(userId, fixtureSubscription(APPLE_1, appleKeys));
    assert.deepEqual(first, { subscribed: true, updated: false, deviceCount: 1 });
    const createdAt = state.getState(userId).pushSubscriptions[0].createdAt;
    assert.deepEqual(state.getState(userId).pushSubscriptions[0].keys, appleKeys);

    const chrome = push.registerPushSubscription(userId, fixtureSubscription(CHROME_1), {
      userAgent: 'Fixture Browser/1.0',
    });
    assert.deepEqual(chrome, { subscribed: true, updated: false, deviceCount: 2 });
    assert.equal(
      state.getState(userId).pushSubscriptions.find((item) => item.endpoint === CHROME_1).userAgent,
      'Fixture Browser/1.0'
    );

    const newAppleKeys = browserKeys();
    const updated = push.registerPushSubscription(userId, fixtureSubscription(APPLE_1, newAppleKeys), {
      userAgent: 'Fixture Browser/2.0',
    });
    assert.deepEqual(updated, { subscribed: true, updated: true, deviceCount: 2 });
    const appleRecord = state.getState(userId).pushSubscriptions.find((item) => item.endpoint === APPLE_1);
    assert.equal(appleRecord.createdAt, createdAt);
    assert.deepEqual(appleRecord.keys, newAppleKeys);
    assert.equal(appleRecord.userAgent, 'Fixture Browser/2.0');

    // A browser that rotated its endpoint can replace the old record in one request.
    const replaced = push.registerPushSubscription(userId, fixtureSubscription(CHROME_2), {
      previousEndpoint: CHROME_1,
      userAgent: 'Fixture Browser/3.0',
    });
    assert.equal(replaced.updated, false);
    assert.equal(replaced.deviceCount, 2);
    assert.deepEqual(
      state.getState(userId).pushSubscriptions.map((item) => item.endpoint).sort(),
      [APPLE_1, CHROME_2].sort()
    );
    assert.equal(push.getPushConfig(userId).deviceCount, 2);

    // Chromium can return a numbered Google push host such as jmt17.google.com.
    const chromeJmt = push.registerPushSubscription(
      userId,
      fixtureSubscription('https://jmt17.google.com/fcm/send/fixture-chrome-jmt')
    );
    assert.deepEqual(chromeJmt, { subscribed: true, updated: false, deviceCount: 3 });

    // Stored state must never contain the VAPID private key.
    const storedVapid = JSON.parse(fs.readFileSync(path.join(dataDir, 'vapid.json'), 'utf8'));
    assert.equal(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8').includes(storedVapid.privateKey), false);

    resetSubscriptions();
    for (let i = 0; i < state.MAX_PUSH_SUBSCRIPTIONS + 2; i += 1) {
      push.registerPushSubscription(userId, fixtureSubscription(`https://web.push.apple.com/fixture-cap-${i}`));
    }
    assert.equal(state.getState(userId).pushSubscriptions.length, state.MAX_PUSH_SUBSCRIPTIONS);
    assert.equal(push.getPushConfig(userId).deviceCount, state.MAX_PUSH_SUBSCRIPTIONS);

    const removed = push.removePushSubscription(userId, 'https://web.push.apple.com/fixture-cap-11');
    assert.deepEqual(removed, { removed: true, deviceCount: state.MAX_PUSH_SUBSCRIPTIONS - 1 });
    assert.throws(() => push.removePushSubscription(userId, ''), httpStatus(400, /endpoint/));
    resetSubscriptions();
  });

  await t.test('builds a real VAPID-signed aes128gcm request for an Apple push endpoint', () => {
    const config = push.getPushConfig(userId);
    const subscription = fixtureSubscription(APPLE_1);
    const details = webpush.generateRequestDetails(
      { endpoint: subscription.endpoint, keys: subscription.keys },
      JSON.stringify({ title: 'AAPL alert', body: 'Test payload' }),
      { TTL: 21600, urgency: 'high', timeout: 10000 }
    );

    assert.equal(details.method, 'POST');
    assert.equal(details.endpoint, APPLE_1);
    assert.equal(details.headers['Content-Encoding'], 'aes128gcm');
    assert.equal(details.headers['Content-Type'], 'application/octet-stream');
    assert.equal(details.headers.TTL, 21600);
    assert.equal(details.headers.Urgency, 'high');
    assert.ok(Buffer.isBuffer(details.body));
    assert.ok(details.body.length > 0);
    assert.equal(Number(details.headers['Content-Length']), details.body.length);

    const authorization = details.headers.Authorization;
    assert.match(authorization, /^vapid t=/);
    const [token, key] = authorization.slice('vapid t='.length).split(', k=');
    assert.equal(key, config.publicKey);
    const [headerPart, payloadPart, signaturePart] = token.split('.');
    assert.ok(headerPart && payloadPart && signaturePart);
    assert.deepEqual(JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')), { typ: 'JWT', alg: 'ES256' });
    const claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    assert.equal(claims.aud, 'https://web.push.apple.com');
    assert.equal(claims.sub, 'mailto:alerts@market-pulse.app');
    const nowSeconds = Math.floor(Date.now() / 1000);
    assert.ok(claims.exp > nowSeconds);
    assert.ok(claims.exp <= nowSeconds + 24 * 60 * 60 + 5);
  });

  await t.test('sendTestPush delivers to every registered device of the user and records success', async () => {
    resetSubscriptions();
    push.registerPushSubscription(userId, fixtureSubscription(APPLE_2));
    push.registerPushSubscription(userId, fixtureSubscription(CHROME_1));

    const calls = [];
    push.__setPushTransportForTests(async (subscription, payload, options) => {
      calls.push({ subscription, payload: JSON.parse(payload), options });
      return { statusCode: 201 };
    });

    try {
      const result = await push.sendTestPush(userId);
      assert.deepEqual(result, { sent: 2, failed: 0, removed: 0, total: 2 });
      assert.equal(calls.length, 2);
      assert.deepEqual(calls.map((call) => call.subscription.endpoint).sort(), [APPLE_2, CHROME_1].sort());
      for (const call of calls) {
        assert.deepEqual(Object.keys(call.subscription).sort(), ['endpoint', 'keys']);
        assert.equal(call.payload.title, 'Market Pulse test notification');
        assert.match(call.payload.body, /even when Market Pulse is closed/);
        assert.equal(call.payload.icon, '/icons/icon-192.png');
        assert.equal(call.payload.badge, '/icons/icon-192.png');
        assert.equal(call.payload.url, '/alerts');
        assert.equal(call.payload.test, true);
        assert.match(call.payload.tag, /^market-pulse-test-\d+$/);
        assert.equal(typeof call.payload.timestamp, 'number');
        assert.deepEqual(call.options, { TTL: 21600, urgency: 'high', timeout: 10000 });
      }
      for (const subscription of state.getState(userId).pushSubscriptions) {
        assert.equal(typeof subscription.lastSuccessAt, 'number');
        assert.equal(subscription.lastError, null);
      }
    } finally {
      push.__setPushTransportForTests(null);
    }
  });

  await t.test('sendTestPush removes gone subscriptions (410) and keeps temporary failures registered', async () => {
    resetSubscriptions();
    push.registerPushSubscription(userId, fixtureSubscription(APPLE_1));
    push.registerPushSubscription(userId, fixtureSubscription(CHROME_1));

    push.__setPushTransportForTests(async (subscription) => {
      if (subscription.endpoint === APPLE_1) {
        const err = new Error('Received unexpected response code');
        err.statusCode = 410;
        throw err;
      }
      return { statusCode: 201 };
    });
    try {
      const result = await push.sendTestPush(userId);
      assert.deepEqual(result, { sent: 1, failed: 0, removed: 1, total: 2 });
      assert.deepEqual(
        state.getState(userId).pushSubscriptions.map((item) => item.endpoint),
        [CHROME_1]
      );
      assert.equal(typeof state.getState(userId).pushSubscriptions[0].lastSuccessAt, 'number');
    } finally {
      push.__setPushTransportForTests(null);
    }

    resetSubscriptions();
    push.registerPushSubscription(userId, fixtureSubscription(APPLE_2));
    push.registerPushSubscription(userId, fixtureSubscription(CHROME_2));
    push.__setPushTransportForTests(async () => {
      const err = new Error('push service unavailable');
      err.statusCode = 503;
      throw err;
    });
    try {
      await assert.rejects(
        () => push.sendTestPush(userId),
        httpStatus(502, /Could not send the test notification\. HTTP 503: push service unavailable/)
      );
      const remaining = state.getState(userId).pushSubscriptions;
      assert.equal(remaining.length, 2);
      for (const subscription of remaining) {
        assert.equal(subscription.lastError, 'HTTP 503: push service unavailable');
        assert.equal(typeof subscription.lastFailureAt, 'number');
      }
    } finally {
      push.__setPushTransportForTests(null);
    }

    resetSubscriptions();
    await assert.rejects(() => push.sendTestPush(userId), httpStatus(400, /No devices are registered/));
  });

  await t.test('runAlertCheck saves the triggered alert and sends the web push payload', async () => {
    resetSubscriptions();
    push.registerPushSubscription(userId, fixtureSubscription(APPLE_1));
    setUserAlert(userId, alertFixture('alert-fixture-1'));
    useChartFixture();

    const calls = [];
    push.__setPushTransportForTests(async (subscription, payload, options) => {
      calls.push({ subscription, payload: JSON.parse(payload), options });
      return { statusCode: 201 };
    });

    try {
      const { runAlertCheck } = await import('../server/alerts.js');
      const result = await runAlertCheck({ userId });

      assert.equal(result.checked, 1);
      assert.equal(result.triggered.length, 1);
      const notification = result.triggered[0];
      assert.equal(notification.title, 'AAPL rose above $330.00');
      assert.equal(notification.body, 'AAPL is $337.76 (+2.75% today). Your alert was set for $330.00.');
      assert.deepEqual(result.push, { alerts: 1, sent: 1, failed: 0, removed: 0, skipped: false, errors: [] });

      assert.equal(calls.length, 1);
      assert.equal(calls[0].subscription.endpoint, APPLE_1);
      assert.equal(calls[0].payload.title, notification.title);
      assert.equal(calls[0].payload.body, notification.body);
      assert.equal(calls[0].payload.icon, '/icons/icon-192.png');
      assert.equal(calls[0].payload.badge, '/icons/icon-192.png');
      assert.equal(calls[0].payload.tag, `market-pulse-${notification.id}`);
      assert.equal(calls[0].payload.url, '/alerts');
      assert.equal(calls[0].payload.notificationId, notification.id);
      assert.equal(calls[0].payload.alertId, 'alert-fixture-1');
      assert.equal(calls[0].payload.symbol, 'AAPL');
      assert.equal(calls[0].payload.type, 'price_above');
      assert.equal(calls[0].payload.createdAt, notification.createdAt);
      assert.deepEqual(calls[0].options, { TTL: 21600, urgency: 'high', timeout: 10000 });

      const after = state.getState(userId);
      assert.equal(after.alerts[0].active, false);
      assert.equal(after.alerts[0].triggerCount, 1);
      assert.equal(after.notifications.length, 1);
      assert.equal(after.notifications[0].read, false);
      assert.equal(after.notifications[0].title, notification.title);
      assert.equal(typeof after.pushSubscriptions[0].lastSuccessAt, 'number');

      const callsBeforeSecondCheck = calls.length;
      const second = await runAlertCheck({ userId });
      assert.equal(second.checked, 0);
      assert.equal(second.triggered.length, 0);
      assert.equal(second.push.skipped, true);
      assert.equal(calls.length, callsBeforeSecondCheck);
    } finally {
      push.__setPushTransportForTests(null);
    }
  });

  await t.test('alert checker loops over all users and pushes only to each alert owner', async () => {
    const bob = state.createUser({ email: 'bob-push@example.com', passwordHash: 'scrypt$fixture' });
    const bobId = bob.id;

    resetSubscriptions(userId);
    resetSubscriptions(bobId);
    push.registerPushSubscription(userId, fixtureSubscription(APPLE_1));
    push.registerPushSubscription(bobId, fixtureSubscription(CHROME_1));

    setUserAlert(userId, alertFixture('alert-owner-alice'));
    setUserAlert(bobId, alertFixture('alert-owner-bob'));
    useChartFixture();

    const calls = [];
    push.__setPushTransportForTests(async (subscription, payload, options) => {
      calls.push({ subscription, payload: JSON.parse(payload), options });
      return { statusCode: 201 };
    });

    try {
      const { runAlertCheck } = await import('../server/alerts.js');
      const result = await runAlertCheck();

      assert.equal(result.checked, 2);
      assert.equal(result.triggered.length, 2);
      assert.deepEqual(result.push, { alerts: 2, sent: 2, failed: 0, removed: 0, skipped: false, errors: [] });
      assert.equal(calls.length, 2);

      const byEndpoint = new Map(calls.map((call) => [call.subscription.endpoint, call.payload]));
      assert.equal(byEndpoint.get(APPLE_1).alertId, 'alert-owner-alice');
      assert.equal(byEndpoint.get(APPLE_1).title, 'AAPL rose above $330.00');
      assert.equal(byEndpoint.get(CHROME_1).alertId, 'alert-owner-bob');
      assert.equal(byEndpoint.get(CHROME_1).title, 'AAPL rose above $330.00');

      const aliceState = state.getState(userId);
      const bobState = state.getState(bobId);
      assert.deepEqual(aliceState.notifications.map((item) => item.alertId), ['alert-owner-alice']);
      assert.deepEqual(bobState.notifications.map((item) => item.alertId), ['alert-owner-bob']);
      assert.equal(aliceState.notifications.some((item) => item.alertId === 'alert-owner-bob'), false);
      assert.equal(bobState.notifications.some((item) => item.alertId === 'alert-owner-alice'), false);
      assert.equal(aliceState.alerts[0].active, false);
      assert.equal(bobState.alerts[0].active, false);
      assert.equal(typeof aliceState.pushSubscriptions[0].lastSuccessAt, 'number');
      assert.equal(typeof bobState.pushSubscriptions[0].lastSuccessAt, 'number');

      // A full check with no active alerts touches no devices.
      const finalCheck = await runAlertCheck();
      assert.equal(finalCheck.checked, 0);
      assert.equal(finalCheck.push.skipped, true);
      assert.equal(calls.length, 2);
    } finally {
      push.__setPushTransportForTests(null);
    }
  });
});
