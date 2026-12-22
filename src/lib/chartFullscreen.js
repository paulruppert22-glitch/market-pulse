// Small pure helpers for chart fullscreen. The React hook lives in src/hooks.ts.

export const FULLSCREEN_HISTORY_KEY = '__mpChartFullscreen';

export function makeFullscreenToken() {
  return `fs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function pushFullscreenHistory(history, token) {
  if (!history || typeof history.pushState !== 'function' || !token) return;
  const current = history.state;
  const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
  try {
    history.pushState({ ...base, [FULLSCREEN_HISTORY_KEY]: token }, '');
  } catch {
    // Some embedded browsers block history changes. Fullscreen still works; back then navigates normally.
  }
}

export function isFullscreenHistoryState(state, token) {
  if (!state || typeof state !== 'object') return false;
  const marker = state[FULLSCREEN_HISTORY_KEY];
  if (!marker) return false;
  return token == null ? true : marker === token;
}

export function removeFullscreenHistory(history, token) {
  if (!history || typeof history.back !== 'function' || !token) return false;
  const state = history.state;
  if (!state || typeof state !== 'object' || state[FULLSCREEN_HISTORY_KEY] !== token) return false;
  try {
    history.back();
    return true;
  } catch {
    return false;
  }
}

export function getFullscreenElement(doc) {
  if (!doc) return null;
  return doc.fullscreenElement || doc.webkitFullscreenElement || null;
}

// iPhone Safari has no usable Fullscreen API for a chart element. In that case this returns false
// and the chart uses its fixed CSS overlay instead.
export function canUseNativeFullscreen(element, doc) {
  if (!element || !doc) return false;
  // A disabled flag applies to the prefixed method too. Some browsers expose both.
  if (doc.fullscreenEnabled === false) return false;
  const standard = typeof element.requestFullscreen === 'function';
  const webkit =
    typeof element.webkitRequestFullscreen === 'function' && doc.webkitFullscreenEnabled !== false;
  return standard || webkit;
}

export function requestNativeFullscreen(element) {
  if (!element) return Promise.resolve(false);
  try {
    let result;
    if (typeof element.requestFullscreen === 'function') {
      result = element.requestFullscreen();
    } else if (typeof element.webkitRequestFullscreen === 'function') {
      result = element.webkitRequestFullscreen();
    } else {
      return Promise.resolve(false);
    }
    return Promise.resolve(result).then(
      () => true,
      () => false
    );
  } catch {
    return Promise.resolve(false);
  }
}

export function exitNativeFullscreen(doc) {
  if (!doc) return Promise.resolve(false);
  try {
    let result;
    if (typeof doc.exitFullscreen === 'function') {
      result = doc.exitFullscreen();
    } else if (typeof doc.webkitExitFullscreen === 'function') {
      result = doc.webkitExitFullscreen();
    } else {
      return Promise.resolve(false);
    }
    return Promise.resolve(result).then(
      () => true,
      () => false
    );
  } catch {
    return Promise.resolve(false);
  }
}

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable === true) return true;
  if (typeof target.closest === 'function') {
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
  }
  return false;
}

export function shouldCloseFullscreenOnEscape(event) {
  if (!event || event.defaultPrevented) return false;
  if (event.key !== 'Escape' && event.key !== 'Esc') return false;
  return !isEditableTarget(event.target);
}
