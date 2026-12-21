import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const swSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');

function loadServiceWorker() {
  const listeners = {};
  const shown = [];
  const opened = [];
  let subscribeHandler = async () => null;
  let fetchHandler = async () => ({ ok: true, status: 201 });

  const self = {
    location: { origin: 'https://pulse.example' },
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    skipWaiting: async () => undefined,
    registration: {
      showNotification: async (title, options) => {
        shown.push({ title, options });
      },
      pushManager: {
        subscribe: (options) => subscribeHandler(options),
      },
    },
    clients: {
      matchAll: async () => [],
      openWindow: async (url) => {
        opened.push(url);
      },
    },
  };

  const sandbox = {
    self,
    URL,
    console: { log: () => undefined, warn: () => undefined, error: () => undefined },
    fetch: (...args) => fetchHandler(...args),
    caches: {
      open: async () => ({ addAll: async () => undefined, put: async () => undefined }),
      keys: async () => [],
      delete: async () => true,
      match: async () => null,
    },
    Date,
    Promise,
    Uint8Array,
    ArrayBuffer,
  };
  vm.runInNewContext(swSource, sandbox, { filename: 'public/sw.js' });

  async function dispatchPush(pushData) {
    const waits = [];
    const event = {
      data:
        pushData === undefined
          ? null
          : {
              json() {
                if (pushData && pushData.__invalidJson) throw new Error('invalid json');
                return pushData;
              },
              text() {
                return typeof pushData === 'string' ? pushData : pushData?.rawText || '';
              },
            },
      waitUntil(promise) {
        waits.push(promise);
      },
    };
    listeners.push(event);
    await Promise.all(waits);
  }

  return {
    listeners,
    shown,
    opened,
    dispatchPush,
    setSubscribeHandler(handler) {
      subscribeHandler = handler;
    },
    setFetchHandler(handler) {
      fetchHandler = handler;
    },
  };
}

test('Service worker push handler shows notifications and handles clicks', async (t) => {
  const sw = loadServiceWorker();

  await t.test('push event shows the server payload immediately', async () => {
    sw.shown.length = 0;
    const payload = {
      title: 'AAPL rose above $330.00',
      body: 'AAPL is $337.76 (+2.75% today). Your alert was set for $330.00.',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: 'market-pulse-notif-1',
      url: '/alerts',
      notificationId: 'notif-1',
    };
    await sw.dispatchPush(payload);
    assert.equal(sw.shown.length, 1);
    assert.equal(sw.shown[0].title, payload.title);
    assert.equal(sw.shown[0].options.body, payload.body);
    assert.equal(sw.shown[0].options.icon, payload.icon);
    assert.equal(sw.shown[0].options.badge, '/icons/icon-192.png');
    assert.equal(sw.shown[0].options.tag, payload.tag);
    // Objects created inside the VM realm have different prototypes, so compare fields directly.
    assert.equal(sw.shown[0].options.data.url, '/alerts');
    assert.equal(sw.shown[0].options.data.notificationId, 'notif-1');
  });

  await t.test('missing or malformed push data still shows a visible notification', async () => {
    sw.shown.length = 0;
    await sw.dispatchPush(undefined);
    assert.equal(sw.shown.length, 1);
    assert.equal(sw.shown[0].title, 'Market Pulse alert');
    assert.equal(sw.shown[0].options.body, 'Open Market Pulse to see your alerts.');
    assert.equal(sw.shown[0].options.data.url, '/alerts');
    assert.match(sw.shown[0].options.tag, /^market-pulse-\d+$/);

    await sw.dispatchPush({ __invalidJson: true, rawText: 'plain text alert' });
    assert.equal(sw.shown.length, 2);
    assert.equal(sw.shown[1].title, 'Market Pulse alert');
    assert.equal(sw.shown[1].options.body, 'plain text alert');
  });

  await t.test('unsafe notification URLs fall back to /alerts', async () => {
    sw.shown.length = 0;
    for (const url of ['https://evil.example/phish', '//evil.example/phish', 'javascript:alert(1)']) {
      await sw.dispatchPush({ title: 'Unsafe URL test', url });
    }
    assert.equal(sw.shown.length, 3);
    assert.ok(sw.shown.every((item) => item.options.data.url === '/alerts'));
  });

  await t.test('notification click opens /alerts when no app window exists', async () => {
    sw.opened.length = 0;
    const waits = [];
    let closed = false;
    sw.listeners.notificationclick({
      notification: {
        close() {
          closed = true;
        },
        data: { url: '/alerts' },
      },
      waitUntil(promise) {
        waits.push(promise);
      },
    });
    await Promise.all(waits);
    assert.equal(closed, true);
    assert.deepEqual(sw.opened, ['https://pulse.example/alerts']);
  });

  await t.test('pushsubscriptionchange registers the replacement subscription', async () => {
    const newSubscription = {
      endpoint: 'https://web.push.apple.com/replacement',
      expirationTime: null,
      keys: { p256dh: 'new-p256dh', auth: 'new-auth' },
    };
    let subscribeOptions = null;
    sw.setSubscribeHandler(async (options) => {
      subscribeOptions = options;
      return { toJSON: () => newSubscription };
    });
    const fetched = [];
    sw.setFetchHandler(async (url, init) => {
      fetched.push({ url, init });
      return { ok: true, status: 201 };
    });

    const applicationServerKey = new Uint8Array([1, 2, 3]).buffer;
    const waits = [];
    sw.listeners.pushsubscriptionchange({
      oldSubscription: { endpoint: 'https://web.push.apple.com/old', options: { applicationServerKey } },
      newSubscription: null,
      waitUntil(promise) {
        waits.push(promise);
      },
    });
    await Promise.all(waits);

    assert.equal(subscribeOptions.userVisibleOnly, true);
    assert.equal(subscribeOptions.applicationServerKey, applicationServerKey);
    assert.equal(fetched.length, 1);
    assert.equal(fetched[0].url, '/api/push/subscribe');
    assert.equal(fetched[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(fetched[0].init.body), {
      subscription: newSubscription,
      previousEndpoint: 'https://web.push.apple.com/old',
    });
  });
});
