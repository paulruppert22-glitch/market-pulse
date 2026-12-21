import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR?.trim() || path.join(ROOT, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const LEGACY_BACKUP_FILE = path.join(DATA_DIR, 'state.v1.json');

export const DEFAULT_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'SPY', 'BTC-USD'];
export const MAX_NOTIFICATIONS = 150;
export const MAX_PUSH_SUBSCRIPTIONS = 10;
export const MAX_SESSIONS_PER_USER = 50;
const STATE_VERSION = 2;

export function getDataDir() {
  return DATA_DIR;
}

export function getStateFilePath() {
  return STATE_FILE;
}

export function getLegacyBackupFilePath() {
  return LEGACY_BACKUP_FILE;
}

function defaultUserState() {
  return { watchlist: [...DEFAULT_SYMBOLS], alerts: [], notifications: [], pushSubscriptions: [] };
}

function defaultStore() {
  return { version: STATE_VERSION, users: [], sessions: [], userStates: {} };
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

function normalizeUserState(raw) {
  if (!raw || typeof raw !== 'object') return defaultUserState();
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

function normalizeUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
  const passwordHash = typeof raw.passwordHash === 'string' ? raw.passwordHash.trim() : '';
  if (!id || !email || !passwordHash) return null;
  return {
    id,
    email,
    passwordHash,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
  };
}

function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const tokenHash = typeof raw.tokenHash === 'string' ? raw.tokenHash.trim() : '';
  const userId = typeof raw.userId === 'string' ? raw.userId.trim() : '';
  const expiresAt = Number(raw.expiresAt);
  if (!tokenHash || !userId || !Number.isFinite(expiresAt) || expiresAt <= 0) return null;
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
  const lastSeenAt = Number.isFinite(raw.lastSeenAt) ? raw.lastSeenAt : createdAt;
  return { tokenHash, userId, createdAt, lastSeenAt, expiresAt };
}

function normalizeStore(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return defaultStore();
  const userIds = new Set();
  const emails = new Set();
  const users = [];
  if (Array.isArray(raw.users)) {
    for (const item of raw.users) {
      const user = normalizeUser(item);
      if (!user || userIds.has(user.id) || emails.has(user.email)) continue;
      userIds.add(user.id);
      emails.add(user.email);
      users.push(user);
    }
  }

  const userStates = {};
  for (const user of users) {
    userStates[user.id] = normalizeUserState(raw.userStates?.[user.id]);
  }

  const tokenHashes = new Set();
  const sessions = [];
  if (Array.isArray(raw.sessions)) {
    for (const item of raw.sessions) {
      const session = normalizeSession(item);
      if (!session) continue;
      if (!userIds.has(session.userId) || tokenHashes.has(session.tokenHash)) continue;
      if (session.expiresAt <= now) continue;
      tokenHashes.add(session.tokenHash);
      sessions.push(session);
    }
  }

  return { version: STATE_VERSION, users, sessions, userStates };
}

function isLegacyState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw.users)) return false;
  if (raw.userStates && typeof raw.userStates === 'object') return false;
  return (
    Array.isArray(raw.watchlist) ||
    Array.isArray(raw.alerts) ||
    Array.isArray(raw.notifications) ||
    Array.isArray(raw.pushSubscriptions)
  );
}

function atomicWriteText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', 0o600);
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // Some filesystems do not support chmod. The file is still written safely.
    }
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors while cleaning up.
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }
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
    if (!fs.existsSync(STATE_FILE)) return defaultStore();
    const mtime = fs.statSync(STATE_FILE).mtimeMs;
    lastMtimeMs = mtime;
    const rawText = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(rawText);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.version === STATE_VERSION &&
      Array.isArray(parsed.users) &&
      parsed.userStates &&
      typeof parsed.userStates === 'object'
    ) {
      return normalizeStore(parsed);
    }
    if (isLegacyState(parsed)) {
      try {
        if (!fs.existsSync(LEGACY_BACKUP_FILE)) {
          atomicWriteText(LEGACY_BACKUP_FILE, rawText);
        }
      } catch (err) {
        console.warn(`[state] Could not back up legacy state file: ${err.message}`);
      }
      console.warn(
        `[state] Found single-user state from an older version. It is kept in ${LEGACY_BACKUP_FILE} and is not used by the accounts version.`
      );
      return defaultStore();
    }
    console.warn('[state] State file has an unknown shape. Starting with empty accounts state.');
    return defaultStore();
  } catch (err) {
    console.warn(`[state] Could not read ${STATE_FILE}; starting with empty accounts state (${err.message})`);
    return defaultStore();
  }
}

let store = load();

// The standalone CLI (npm run check-alerts) writes the same JSON file from another process.
// Reload when the file changed on disk so the server and the CLI do not overwrite each other.
function syncFromDisk() {
  const mtime = readMtime();
  if (!mtime || mtime === lastMtimeMs) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    store = normalizeStore(parsed);
    lastMtimeMs = mtime;
  } catch (err) {
    console.warn(`[state] Could not reload ${STATE_FILE}: ${err.message}`);
  }
}

function pruneSessions(items, now = Date.now()) {
  const userIds = new Set(store.users.map((user) => user.id));
  return items.filter((session) => session.expiresAt > now && userIds.has(session.userId));
}

function persist() {
  store.sessions = pruneSessions(store.sessions);
  atomicWriteText(STATE_FILE, JSON.stringify(store, null, 2));
  lastMtimeMs = readMtime();
}

try {
  persist();
} catch (err) {
  console.warn(`[state] Could not write state file: ${err.message}`);
}

function publicUser(user) {
  return { id: user.id, email: user.email, createdAt: user.createdAt };
}

function requireUserState(userId) {
  if (typeof userId !== 'string' || !userId) {
    const err = new Error('A user id is required.');
    err.status = 401;
    throw err;
  }
  if (!store.users.some((user) => user.id === userId)) {
    const err = new Error('User not found.');
    err.status = 404;
    throw err;
  }
  if (!store.userStates[userId]) {
    store.userStates[userId] = defaultUserState();
  }
  return store.userStates[userId];
}

export function listUsers() {
  syncFromDisk();
  return store.users.map(publicUser);
}

export function findUserByEmail(email) {
  syncFromDisk();
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized) return null;
  const user = store.users.find((item) => item.email === normalized);
  return user ? { ...user } : null;
}

export function findUserById(id) {
  syncFromDisk();
  const user = store.users.find((item) => item.id === id);
  return user ? { ...user } : null;
}

export function createUser({ email, passwordHash }) {
  syncFromDisk();
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized) {
    const err = new Error('Enter a valid email address.');
    err.status = 400;
    throw err;
  }
  if (typeof passwordHash !== 'string' || !passwordHash.trim()) {
    const err = new Error('A password hash is required.');
    err.status = 400;
    throw err;
  }
  if (store.users.some((item) => item.email === normalized)) {
    const err = new Error('An account with this email already exists. Sign in instead.');
    err.status = 409;
    err.code = 'EMAIL_TAKEN';
    throw err;
  }
  const user = {
    id: crypto.randomUUID(),
    email: normalized,
    passwordHash: passwordHash.trim(),
    createdAt: Date.now(),
  };
  store.users.push(user);
  store.userStates[user.id] = defaultUserState();
  persist();
  return publicUser(user);
}

export function createSession(userId, tokenHash, { now = Date.now(), ttlMs } = {}) {
  syncFromDisk();
  if (!store.users.some((user) => user.id === userId)) {
    const err = new Error('User not found.');
    err.status = 404;
    throw err;
  }
  if (typeof tokenHash !== 'string' || !tokenHash) {
    throw new Error('A session token hash is required.');
  }
  const lifetime = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 30 * 24 * 60 * 60 * 1000;
  store.sessions = pruneSessions(store.sessions, now).filter((session) => session.tokenHash !== tokenHash);
  const session = {
    tokenHash,
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + lifetime,
  };
  store.sessions.push(session);

  const userSessions = store.sessions
    .filter((item) => item.userId === userId)
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  if (userSessions.length > MAX_SESSIONS_PER_USER) {
    const keep = new Set(userSessions.slice(0, MAX_SESSIONS_PER_USER).map((item) => item.tokenHash));
    store.sessions = store.sessions.filter((item) => item.userId !== userId || keep.has(item.tokenHash));
  }

  persist();
  return { ...session };
}

export function findSession(tokenHash, { now = Date.now() } = {}) {
  syncFromDisk();
  if (typeof tokenHash !== 'string' || !tokenHash) return null;
  const session = store.sessions.find((item) => item.tokenHash === tokenHash);
  if (!session) return null;
  if (session.expiresAt <= now) {
    store.sessions = store.sessions.filter((item) => item.tokenHash !== tokenHash);
    persist();
    return null;
  }
  const user = store.users.find((item) => item.id === session.userId);
  if (!user) {
    store.sessions = store.sessions.filter((item) => item.tokenHash !== tokenHash);
    persist();
    return null;
  }
  return { session: { ...session }, user: { ...user } };
}

export function touchSession(tokenHash, { expiresAt, lastSeenAt = Date.now() } = {}) {
  syncFromDisk();
  const session = store.sessions.find((item) => item.tokenHash === tokenHash);
  if (!session) return null;
  if (Number.isFinite(expiresAt)) session.expiresAt = expiresAt;
  session.lastSeenAt = lastSeenAt;
  persist();
  return { ...session };
}

export function deleteSession(tokenHash) {
  syncFromDisk();
  if (typeof tokenHash !== 'string' || !tokenHash) return false;
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((item) => item.tokenHash !== tokenHash);
  if (store.sessions.length === before) return false;
  persist();
  return true;
}

export function getState(userId) {
  syncFromDisk();
  return requireUserState(userId);
}

export function mutateState(userId, mutator) {
  syncFromDisk();
  const state = requireUserState(userId);
  const result = mutator(state);
  if (!Array.isArray(state.notifications)) state.notifications = [];
  if (state.notifications.length > MAX_NOTIFICATIONS) {
    state.notifications = state.notifications.slice(0, MAX_NOTIFICATIONS);
  }
  persist();
  return result;
}
