import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FULLSCREEN_HISTORY_KEY,
  canUseNativeFullscreen,
  exitNativeFullscreen,
  getFullscreenElement,
  isFullscreenHistoryState,
  makeFullscreenToken,
  pushFullscreenHistory,
  removeFullscreenHistory,
  requestNativeFullscreen,
  shouldCloseFullscreenOnEscape,
} from '../src/lib/chartFullscreen.js';

class FakeHistory {
  constructor(state) {
    this.state = state;
    this.entries = [state];
    this.backCalls = 0;
  }

  pushState(state) {
    this.entries.push(state);
    this.state = state;
  }

  back() {
    this.backCalls += 1;
    if (this.entries.length > 1) this.entries.pop();
    this.state = this.entries[this.entries.length - 1];
  }
}

test('chart fullscreen helpers', async (t) => {
  await t.test('native fullscreen detection handles standard, webkit and iPhone fallback', () => {
    const standardElement = { requestFullscreen() {} };
    assert.equal(canUseNativeFullscreen(standardElement, { fullscreenEnabled: true }), true);
    assert.equal(canUseNativeFullscreen(standardElement, {}), true);
    assert.equal(canUseNativeFullscreen(standardElement, { fullscreenEnabled: false }), false);

    const webkitElement = { webkitRequestFullscreen() {} };
    assert.equal(canUseNativeFullscreen(webkitElement, {}), true);
    assert.equal(canUseNativeFullscreen(webkitElement, { webkitFullscreenEnabled: false }), false);

    // Chromium exposes both APIs. A disabled standard flag must also block the prefixed method.
    const bothElement = { requestFullscreen() {}, webkitRequestFullscreen() {} };
    assert.equal(
      canUseNativeFullscreen(bothElement, { fullscreenEnabled: false, webkitFullscreenEnabled: true }),
      false
    );

    // iPhone Safari style: no usable Fullscreen API for a chart element, so the CSS overlay is used.
    assert.equal(canUseNativeFullscreen({}, { fullscreenEnabled: false }), false);
    assert.equal(canUseNativeFullscreen({}, {}), false);
    assert.equal(canUseNativeFullscreen(null, {}), false);
    assert.equal(canUseNativeFullscreen({}, null), false);
  });

  await t.test('native fullscreen request uses the standard API, then webkit, and falls back safely', async () => {
    let standardCalls = 0;
    const standardElement = {
      requestFullscreen() {
        standardCalls += 1;
        return Promise.resolve();
      },
    };
    assert.equal(await requestNativeFullscreen(standardElement), true);
    assert.equal(standardCalls, 1);

    let webkitCalls = 0;
    const webkitElement = {
      webkitRequestFullscreen() {
        webkitCalls += 1;
      },
    };
    assert.equal(await requestNativeFullscreen(webkitElement), true);
    assert.equal(webkitCalls, 1);

    const rejectingElement = { requestFullscreen: () => Promise.reject(new Error('not allowed')) };
    assert.equal(await requestNativeFullscreen(rejectingElement), false);

    const throwingElement = {
      requestFullscreen() {
        throw new Error('unsupported');
      },
    };
    assert.equal(await requestNativeFullscreen(throwingElement), false);
    assert.equal(await requestNativeFullscreen({}), false);
    assert.equal(await requestNativeFullscreen(null), false);
  });

  await t.test('fullscreen element and exit helpers support prefixed browsers', async () => {
    const element = { tagName: 'SECTION' };
    assert.equal(getFullscreenElement({ fullscreenElement: element, webkitFullscreenElement: null }), element);
    assert.equal(getFullscreenElement({ fullscreenElement: null, webkitFullscreenElement: element }), element);
    assert.equal(getFullscreenElement({ fullscreenElement: null, webkitFullscreenElement: null }), null);
    assert.equal(getFullscreenElement(null), null);

    let standardExits = 0;
    assert.equal(
      await exitNativeFullscreen({
        exitFullscreen() {
          standardExits += 1;
          return Promise.resolve();
        },
      }),
      true
    );
    assert.equal(standardExits, 1);

    let webkitExits = 0;
    assert.equal(
      await exitNativeFullscreen({
        webkitExitFullscreen() {
          webkitExits += 1;
        },
      }),
      true
    );
    assert.equal(webkitExits, 1);

    assert.equal(await exitNativeFullscreen({ exitFullscreen: () => Promise.reject(new Error('no')) }), false);
    assert.equal(await exitNativeFullscreen({}), false);
    assert.equal(await exitNativeFullscreen(null), false);
  });

  await t.test('fullscreen history entry preserves router state and cleans up with back', () => {
    const routerState = { usr: { from: 'watchlist' }, key: 'abc123', idx: 4 };
    const history = new FakeHistory(routerState);
    const token = makeFullscreenToken();
    pushFullscreenHistory(history, token);
    assert.deepEqual(history.state, {
      usr: { from: 'watchlist' },
      key: 'abc123',
      idx: 4,
      [FULLSCREEN_HISTORY_KEY]: token,
    });
    assert.equal(isFullscreenHistoryState(history.state, token), true);
    assert.equal(isFullscreenHistoryState(history.state), true);
    assert.equal(isFullscreenHistoryState(history.state, 'other-token'), false);
    assert.equal(isFullscreenHistoryState(null, token), false);
    assert.equal(isFullscreenHistoryState([], token), false);

    // A stale token must not call history.back().
    assert.equal(removeFullscreenHistory(history, 'other-token'), false);
    assert.equal(history.backCalls, 0);
    assert.equal(history.state[FULLSCREEN_HISTORY_KEY], token);

    assert.equal(removeFullscreenHistory(history, token), true);
    assert.equal(history.backCalls, 1);
    assert.deepEqual(history.state, routerState);
    assert.equal(isFullscreenHistoryState(history.state, token), false);

    // Empty or odd router states still get a clean marker object.
    const emptyHistory = new FakeHistory(null);
    pushFullscreenHistory(emptyHistory, 'tok-null');
    assert.deepEqual(emptyHistory.state, { [FULLSCREEN_HISTORY_KEY]: 'tok-null' });
    const arrayHistory = new FakeHistory(['odd']);
    pushFullscreenHistory(arrayHistory, 'tok-array');
    assert.deepEqual(arrayHistory.state, { [FULLSCREEN_HISTORY_KEY]: 'tok-array' });
    assert.doesNotThrow(() => pushFullscreenHistory(null, 'tok'));
    assert.doesNotThrow(() => pushFullscreenHistory(emptyHistory, ''));
    assert.equal(removeFullscreenHistory(null, 'tok'), false);
    assert.equal(removeFullscreenHistory(emptyHistory, ''), false);

    // Embedded browsers that block history changes must not stop fullscreen.
    const blockedHistory = {
      state: null,
      pushState() {
        throw new Error('blocked');
      },
      back() {
        throw new Error('blocked');
      },
    };
    assert.doesNotThrow(() => pushFullscreenHistory(blockedHistory, 'tok-blocked'));
    blockedHistory.state = { [FULLSCREEN_HISTORY_KEY]: 'tok-blocked' };
    assert.equal(removeFullscreenHistory(blockedHistory, 'tok-blocked'), false);
  });

  await t.test('Escape closes fullscreen only outside editable fields and when not already handled', () => {
    const div = { tagName: 'DIV' };
    assert.equal(shouldCloseFullscreenOnEscape({ key: 'Escape', target: div, defaultPrevented: false }), true);
    assert.equal(shouldCloseFullscreenOnEscape({ key: 'Esc', target: div, defaultPrevented: false }), true);
    assert.equal(shouldCloseFullscreenOnEscape({ key: 'Enter', target: div, defaultPrevented: false }), false);
    assert.equal(shouldCloseFullscreenOnEscape({ key: 'Escape', target: div, defaultPrevented: true }), false);

    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      assert.equal(
        shouldCloseFullscreenOnEscape({ key: 'Escape', target: { tagName }, defaultPrevented: false }),
        false,
        `${tagName} keeps its own Escape handling`
      );
    }
    assert.equal(
      shouldCloseFullscreenOnEscape({
        key: 'Escape',
        target: { tagName: 'DIV', isContentEditable: true },
        defaultPrevented: false,
      }),
      false
    );
    assert.equal(
      shouldCloseFullscreenOnEscape({
        key: 'Escape',
        target: { tagName: 'SPAN', closest: (selector) => (selector.includes('input') ? {} : null) },
        defaultPrevented: false,
      }),
      false
    );
    assert.equal(shouldCloseFullscreenOnEscape(null), false);
    assert.equal(shouldCloseFullscreenOnEscape({ key: 'Escape', target: null }), true);
  });

  await t.test('fullscreen tokens are unique and non-empty', () => {
    const tokens = new Set();
    for (let i = 0; i < 25; i += 1) {
      const token = makeFullscreenToken();
      assert.equal(typeof token, 'string');
      assert.ok(token.startsWith('fs-') && token.length > 6);
      tokens.add(token);
    }
    assert.equal(tokens.size, 25);
  });
});
