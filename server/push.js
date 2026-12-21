import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { getDataDir, getState, listUsers, MAX_PUSH_SUBSCRIPTIONS, mutateState } from './state.js';

const PUSH_TTL_SECONDS = 6 * 60 * 60;
const PUSH_TIMEOUT_MS = 10 * 1000;
const MAX_PAYLOAD_BYTES = 3800;
const DEFAULT_VAPID_SUBJECT = 'mailto:alerts@market-pulse.app';
const VAPID_FILE_NAME = 'vapid.json';

// Standard browser push services. Restricting endpoints keeps the open test API
// from being used as a relay to arbitrary hosts. Chrome uses both fcm.googleapis.com
// and numbered hosts such as jmt17.google.com; Safari uses web.push.apple.com.
const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.push.apple.com',
  '.google.com',
  '.googleapis.com',
  '.mozilla.com',
  '.notify.windows.com',
];

let vapid = null;
let vapidError = null;
let initializationAttempted = false;
let pushTransport = null;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function vapidFilePath() {
  return path.join(getDataDir(), VAPID_FILE_NAME);
}

function readVapidEnv() {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  if (!publicKey && !privateKey) return null;
  if (!publicKey || !privateKey) {
    throw new Error('Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or leave both unset.');
  }
  return { publicKey, privateKey, source: 'env' };
}

function readVapidFile() {
  const file = vapidFilePath();
  if (!fs.existsSync(file)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`Could not read VAPID keys from ${file}: ${err.message}`);
  }
  if (typeof parsed?.publicKey !== 'string' || typeof parsed?.privateKey !== 'string') {
    throw new Error(`VAPID key file ${file} is missing publicKey or privateKey.`);
  }
  return { publicKey: parsed.publicKey, privateKey: parsed.privateKey, source: 'file' };
}

function createVapidFile() {
  const generated = webpush.generateVAPIDKeys();
  const file = vapidFilePath();
  const payload =
    JSON.stringify(
      {
        publicKey: generated.publicKey,
        privateKey: generated.privateKey,
        createdAt: new Date().toISOString(),
      },
      null,
      2
    ) + '\n';
  fs.mkdirSync(getDataDir(), { recursive: true });
  try {
    fs.writeFileSync(file, payload, { flag: 'wx', mode: 0o600 });
    return { ...generated, source: 'generated' };
  } catch (err) {
    if (err?.code === 'EEXIST') {
      const existing = readVapidFile();
      if (existing) return existing;
    }
    throw err;
  }
}

/**
 * Loads VAPID keys from the environment or data/vapid.json, or creates the file on first run.
 * Returns { enabled, publicKey, source, error } and never exposes the private key.
 */
export function initializePush() {
  if (initializationAttempted) {
    return {
      enabled: Boolean(vapid),
      publicKey: vapid?.publicKey || null,
      source: vapid?.source || null,
      error: vapidError,
    };
  }
  initializationAttempted = true;
  try {
    let keys = readVapidEnv();
    if (!keys) keys = readVapidFile() || createVapidFile();
    const subject = (process.env.VAPID_SUBJECT || '').trim() || DEFAULT_VAPID_SUBJECT;
    webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
    vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey, subject, source: keys.source || 'file' };
    vapidError = null;
  } catch (err) {
    vapid = null;
    vapidError = err.message;
    console.warn(`[push] Web push is disabled: ${err.message}`);
  }
  return {
    enabled: Boolean(vapid),
    publicKey: vapid?.publicKey || null,
    source: vapid?.source || null,
    error: vapidError,
  };
}

function requireVapid() {
  initializePush();
  if (!vapid) throw httpError(503, 'Web push is not set up on this server. Check the server configuration.');
  return vapid;
}

export function getPushConfig(userId) {
  initializePush();
  const state = userId ? getState(userId) : null;
  return {
    enabled: Boolean(vapid),
    publicKey: vapid?.publicKey || null,
    deviceCount: state ? state.pushSubscriptions.length : 0,
  };
}

export function getTotalPushDeviceCount() {
  return listUsers().reduce((sum, user) => sum + getState(user.id).pushSubscriptions.length, 0);
}

function isAllowedPushEndpoint(url) {
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function validatePushSubscription(input) {
  if (!input || typeof input !== 'object') {
    throw httpError(400, 'A valid push subscription is required.');
  }
  const endpoint = typeof input.endpoint === 'string' ? input.endpoint.trim() : '';
  if (!endpoint || endpoint.length > 4096) {
    throw httpError(400, 'A valid push subscription endpoint is required.');
  }
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw httpError(400, 'The push subscription endpoint is not a valid URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw httpError(400, 'The push subscription endpoint must use HTTPS.');
  }
  if (!isAllowedPushEndpoint(parsed)) {
    throw httpError(400, 'This push service is not supported.');
  }

  const p256dh = typeof input.keys?.p256dh === 'string' ? input.keys.p256dh : '';
  const auth = typeof input.keys?.auth === 'string' ? input.keys.auth : '';
  const keyPattern = /^[A-Za-z0-9_-]+$/;
  let keysValid = keyPattern.test(p256dh) && Buffer.from(p256dh, 'base64url').length === 65;
  keysValid = keysValid && keyPattern.test(auth) && Buffer.from(auth, 'base64url').length >= 16;
  if (!keysValid) {
    throw httpError(400, 'The push subscription keys are not valid.');
  }

  const expirationRaw = Number(input.expirationTime);
  const expirationTime = Number.isFinite(expirationRaw) && expirationRaw > 0 ? Math.floor(expirationRaw) : null;
  return { endpoint, keys: { p256dh, auth }, expirationTime };
}

export function registerPushSubscription(userId, input, { previousEndpoint = null, userAgent = '' } = {}) {
  requireVapid();
  const subscription = validatePushSubscription(input);
  const now = Date.now();
  const cleanPrevious =
    typeof previousEndpoint === 'string' && previousEndpoint.length <= 4096 ? previousEndpoint.trim() : '';
  const cleanUserAgent = typeof userAgent === 'string' ? userAgent.slice(0, 300) : '';

  // A browser push endpoint belongs to one account at a time. When a different user signs in
  // on the same device and turns on push, move the endpoint to that user.
  for (const other of listUsers()) {
    if (other.id === userId) continue;
    const otherState = getState(other.id);
    if (otherState.pushSubscriptions.some((item) => item.endpoint === subscription.endpoint)) {
      mutateState(other.id, (draft) => {
        draft.pushSubscriptions = draft.pushSubscriptions.filter((item) => item.endpoint !== subscription.endpoint);
      });
    }
  }

  return mutateState(userId, (state) => {
    const existing = state.pushSubscriptions.find((item) => item.endpoint === subscription.endpoint) || null;
    const record = {
      endpoint: subscription.endpoint,
      keys: subscription.keys,
      expirationTime: subscription.expirationTime,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      userAgent: cleanUserAgent || existing?.userAgent || '',
      lastSuccessAt: existing?.lastSuccessAt || null,
      lastFailureAt: null,
      lastError: null,
    };
    state.pushSubscriptions = state.pushSubscriptions.filter(
      (item) => item.endpoint !== subscription.endpoint && (!cleanPrevious || item.endpoint !== cleanPrevious)
    );
    state.pushSubscriptions.unshift(record);
    if (state.pushSubscriptions.length > MAX_PUSH_SUBSCRIPTIONS) {
      state.pushSubscriptions = state.pushSubscriptions.slice(0, MAX_PUSH_SUBSCRIPTIONS);
    }
    return {
      subscribed: true,
      updated: Boolean(existing),
      deviceCount: state.pushSubscriptions.length,
    };
  });
}

export function removePushSubscription(userId, endpoint) {
  const clean = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (!clean) throw httpError(400, 'A push subscription endpoint is required.');
  return mutateState(userId, (state) => {
    const before = state.pushSubscriptions.length;
    state.pushSubscriptions = state.pushSubscriptions.filter((item) => item.endpoint !== clean);
    return {
      removed: state.pushSubscriptions.length !== before,
      deviceCount: state.pushSubscriptions.length,
    };
  });
}

// Test hook: lets tests observe the exact payload and options without calling a real push service.
export function __setPushTransportForTests(transport) {
  pushTransport = typeof transport === 'function' ? transport : null;
}

function deliver(subscription, payload, options) {
  if (pushTransport) return pushTransport(subscription, payload, options);
  return webpush.sendNotification(subscription, payload, options);
}

/**
 * Sends one JSON payload to every registered device. Subscriptions that the push service
 * reports as gone (HTTP 404 or 410) are removed. Other failures stay registered and are recorded.
 */
export async function sendWebPush(userId, payload, { urgency = 'high', ttlSeconds = PUSH_TTL_SECONDS } = {}) {
  initializePush();
  const snapshot = getState(userId).pushSubscriptions.map((item) => ({
    endpoint: item.endpoint,
    keys: { p256dh: item.keys.p256dh, auth: item.keys.auth },
  }));
  if (!snapshot.length) {
    return { total: 0, sent: 0, failed: 0, removed: 0, skipped: true, errors: [] };
  }
  if (!vapid) {
    return {
      total: snapshot.length,
      sent: 0,
      failed: snapshot.length,
      removed: 0,
      skipped: true,
      errors: [vapidError || 'Web push is not set up on this server.'],
    };
  }

  const payloadText = JSON.stringify(payload);
  if (Buffer.byteLength(payloadText, 'utf8') > MAX_PAYLOAD_BYTES) {
    throw httpError(400, 'Push message is too large.');
  }
  const options = { TTL: ttlSeconds, urgency, timeout: PUSH_TIMEOUT_MS };

  const results = await Promise.all(
    snapshot.map(async (subscription) => {
      try {
        await deliver(subscription, payloadText, options);
        return { endpoint: subscription.endpoint, ok: true };
      } catch (err) {
        return {
          endpoint: subscription.endpoint,
          ok: false,
          statusCode: Number(err?.statusCode) || 0,
          message: err?.message || 'Push delivery failed',
        };
      }
    })
  );

  const now = Date.now();
  const succeeded = new Set();
  const gone = new Set();
  const failures = new Map();
  for (const result of results) {
    if (result.ok) {
      succeeded.add(result.endpoint);
    } else if (result.statusCode === 404 || result.statusCode === 410) {
      gone.add(result.endpoint);
    } else {
      const detail = `${result.statusCode ? `HTTP ${result.statusCode}: ` : ''}${result.message}`.slice(0, 300);
      failures.set(result.endpoint, detail);
    }
  }

  mutateState(userId, (state) => {
    state.pushSubscriptions = state.pushSubscriptions.filter((item) => !gone.has(item.endpoint));
    for (const item of state.pushSubscriptions) {
      if (succeeded.has(item.endpoint)) {
        item.lastSuccessAt = now;
        item.lastFailureAt = null;
        item.lastError = null;
      } else if (failures.has(item.endpoint)) {
        item.lastFailureAt = now;
        item.lastError = failures.get(item.endpoint);
      }
    }
  });

  return {
    total: snapshot.length,
    sent: succeeded.size,
    failed: failures.size,
    removed: gone.size,
    skipped: false,
    errors: results
      .filter((item) => !item.ok)
      .map((item) => `${item.statusCode ? `HTTP ${item.statusCode}: ` : ''}${item.message}`),
  };
}

export async function sendAlertPushes(userId, notifications) {
  const list = Array.isArray(notifications) ? notifications.filter((item) => item && item.title) : [];
  if (!list.length) {
    return { alerts: 0, sent: 0, failed: 0, removed: 0, skipped: true, errors: [] };
  }
  const results = await Promise.all(
    list.map((item) =>
      sendWebPush(userId, {
        title: item.title,
        body: item.body || '',
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: `market-pulse-${item.id}`,
        url: '/alerts',
        notificationId: item.id,
        alertId: item.alertId,
        symbol: item.symbol,
        type: item.type,
        createdAt: item.createdAt,
        timestamp: item.createdAt,
      })
    )
  );
  return {
    alerts: list.length,
    sent: results.reduce((sum, result) => sum + result.sent, 0),
    failed: results.reduce((sum, result) => sum + result.failed, 0),
    removed: results.reduce((sum, result) => sum + result.removed, 0),
    skipped: results.every((result) => result.skipped),
    errors: results.flatMap((result) => result.errors || []),
  };
}

export async function sendTestPush(userId) {
  requireVapid();
  if (!getState(userId).pushSubscriptions.length) {
    throw httpError(400, 'No devices are registered for push notifications yet. Turn on notifications on your phone first.');
  }
  const result = await sendWebPush(userId, {
    title: 'Market Pulse test notification',
    body: 'Web push is working. Alerts will reach this device even when Market Pulse is closed.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: `market-pulse-test-${Date.now()}`,
    url: '/alerts',
    test: true,
    timestamp: Date.now(),
  });
  if (result.sent === 0) {
    const detail =
      result.removed > 0
        ? 'The saved device subscription expired. Turn web push off and on again on the device.'
        : result.errors?.[0] || 'The push service did not accept the message.';
    throw httpError(502, `Could not send the test notification. ${detail}`);
  }
  return {
    sent: result.sent,
    failed: result.failed,
    removed: result.removed,
    total: result.total,
  };
}
