import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR?.trim() || path.join(ROOT, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'state.json');

export const DEFAULT_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'SPY', 'BTC-USD'];
export const MAX_NOTIFICATIONS = 150;
export const MAX_PUSH_SUBSCRIPTIONS = 10;

export function getDataDir() {
  return DATA_DIR;
}

function defaultState() {
  return { watchlist: [...DEFAULT_SYMBOLS], alerts: [], notifications: [], pushSubscriptions: [] };
}

function cleanSymbol(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function normalizePushSubscriptions(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const endpoint = typeof item.endpoint === 'string' ? item.endpoint.trim() : '';
    const p256dh = typeof item.keys?.p256dh === 'string' ? item.keys.p256dh : '';
    const auth = typeof item.keys?.auth === 'string' ? item.keys.auth : '';
    if (!endpoint.startsWith('https://') || !p256dh || !auth || seen.has(endpoint)) continue;
    seen.add(endpoint);
    out.push({
      endpoint,
      keys: { p256dh, auth },
      expirationTime: Number.isFinite(item.expirationTime) ? item.expirationTime : null,
      createdAt: Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
      userAgent: typeof item.userAgent === 'string' ? item.userAgent.slice(0, 300) : '',
      lastSuccessAt: Number.isFinite(item.lastSuccessAt) ? item.lastSuccessAt : null,
      lastFailureAt: Number.isFinite(item.lastFailureAt) ? item.lastFailureAt : null,
      lastError: typeof item.lastError === 'string' ? item.lastError.slice(0, 300) : null,
    });
    if (out.length >= MAX_PUSH_SUBSCRIPTIONS) break;
  }
  return out;
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object') return defaultState();
  const watchlist = Array.isArray(raw.watchlist)
    ? Array.from(new Set(raw.watchlist.map(cleanSymbol).filter(Boolean)))
    : [...DEFAULT_SYMBOLS];
  return {
    watchlist,
    alerts: Array.isArray(raw.alerts) ? raw.alerts.filter((item) => item && typeof item === 'object') : [],
    notifications: Array.isArray(raw.notifications)
      ? raw.notifications.filter((item) => item && typeof item === 'object').slice(0, MAX_NOTIFICATIONS)
      : [],
    pushSubscriptions: normalizePushSubscriptions(raw.pushSubscriptions),
  };
}

let lastMtimeMs = 0;

function readMtime() {
  try {
    return fs.statSync(STATE_FILE).mtimeMs;
  } catch {
    return 0;
  }
}

function load() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const mtime = fs.statSync(STATE_FILE).mtimeMs;
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      lastMtimeMs = mtime;
      return normalizeState(parsed);
    }
  } catch (err) {
    console.warn(`[state] Could not read ${STATE_FILE}; starting with defaults (${err.message})`);
  }
  return defaultState();
}

let state = load();

// The standalone CLI (npm run check-alerts) writes the same JSON file from another process.
// Reload when the file changed on disk so the server and the CLI do not overwrite each other.
function syncFromDisk() {
  const mtime = readMtime();
  if (!mtime || mtime === lastMtimeMs) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    state = normalizeState(parsed);
    lastMtimeMs = mtime;
  } catch (err) {
    console.warn(`[state] Could not reload ${STATE_FILE}: ${err.message}`);
  }
}

function persist() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, STATE_FILE);
  lastMtimeMs = readMtime();
}

try {
  persist();
} catch (err) {
  console.warn(`[state] Could not write state file: ${err.message}`);
}

export function getState() {
  syncFromDisk();
  return state;
}

export function mutateState(mutator) {
  syncFromDisk();
  const result = mutator(state);
  if (state.notifications.length > MAX_NOTIFICATIONS) {
    state.notifications = state.notifications.slice(0, MAX_NOTIFICATIONS);
  }
  persist();
  return result;
}

export function getStateFilePath() {
  return STATE_FILE;
}
