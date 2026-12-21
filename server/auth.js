import crypto from 'node:crypto';
import { promisify } from 'node:util';
import {
  createSession,
  createUser,
  deleteSession,
  findSession,
  findUserByEmail,
  touchSession,
} from './state.js';

const scryptAsync = promisify(crypto.scrypt);

export const SESSION_COOKIE_NAME = 'mp_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_MAX_ATTEMPTS = 10;

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_MAX_MEMORY = 64 * 1024 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let dummyHashPromise = null;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function validateEmail(email) {
  if (!email) return 'Enter your email address.';
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return 'Enter a valid email address.';
  return null;
}

export function validateNewPassword(password) {
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 200) return 'Password must be 200 characters or less.';
  return null;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(String(password), salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAX_MEMORY,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

export async function verifyPassword(password, storedHash) {
  const parts = typeof storedHash === 'string' ? storedHash.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || N <= 0 || r <= 0 || p <= 0) return false;
  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[4], 'base64url');
    expected = Buffer.from(parts[5], 'base64url');
  } catch {
    return false;
  }
  if (!salt.length || expected.length < 16) return false;
  try {
    const derived = await scryptAsync(String(password), salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAX_MEMORY,
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function getDummyHash() {
  if (!dummyHashPromise) dummyHashPromise = hashPassword(crypto.randomBytes(24).toString('hex'));
  return dummyHashPromise;
}

function publicUser(user) {
  return { id: user.id, email: user.email, createdAt: user.createdAt };
}

export async function registerUser(rawEmail, password) {
  const email = normalizeEmail(rawEmail);
  const emailError = validateEmail(email);
  if (emailError) throw httpError(400, emailError);
  const passwordError = validateNewPassword(password);
  if (passwordError) throw httpError(400, passwordError);
  if (findUserByEmail(email)) {
    throw httpError(409, 'An account with this email already exists. Sign in instead.');
  }
  const passwordHash = await hashPassword(password);
  try {
    return createUser({ email, passwordHash });
  } catch (err) {
    if (err?.code === 'EMAIL_TAKEN' || err?.status === 409) {
      throw httpError(409, 'An account with this email already exists. Sign in instead.');
    }
    throw err;
  }
}

export async function loginUser(rawEmail, password) {
  const email = normalizeEmail(rawEmail);
  if (!email || typeof password !== 'string' || !password) {
    throw httpError(400, 'Enter your email and password.');
  }
  const user = findUserByEmail(email);
  if (!user) {
    // Run the same slow hash for unknown emails so response timing does not reveal registered accounts.
    try {
      await verifyPassword(password, await getDummyHash());
    } catch {
      // Ignore dummy hash errors. The login still fails below.
    }
    throw httpError(401, 'Email or password is not correct.');
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) throw httpError(401, 'Email or password is not correct.');
  return publicUser(user);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function startSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const session = createSession(userId, hashToken(token), { now, ttlMs: SESSION_TTL_MS });
  return { token, expiresAt: session.expiresAt };
}

export function endSession(token) {
  if (typeof token !== 'string' || !token) return false;
  return deleteSession(hashToken(token));
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

function isSecureRequest(req) {
  if (req.secure) return true;
  const forwarded = String(req.get?.('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  return forwarded === 'https';
}

function cookieSecurity(req) {
  return isSecureRequest(req) ? '; Secure' : '';
}

export function setSessionCookie(req, res, token, { expiresAt = Date.now() + SESSION_TTL_MS } = {}) {
  const maxAge = Math.max(1, Math.floor((expiresAt - Date.now()) / 1000));
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${cookieSecurity(req)}`
  );
}

export function clearSessionCookie(req, res) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecurity(req)}`
  );
}

export function getSessionToken(req) {
  const cookies = parseCookies(req.headers.cookie);
  const value = cookies[SESSION_COOKIE_NAME];
  return typeof value === 'string' && value ? value : '';
}

/**
 * Reads the session cookie and attaches req.user when the session is valid.
 * Sliding expiry extends the server-side session and refreshes the cookie at most once per hour.
 */
export function attachSession(req, res, next) {
  req.user = null;
  req.sessionToken = '';
  const token = getSessionToken(req);
  if (!token) return next();
  const tokenHash = hashToken(token);
  try {
    const found = findSession(tokenHash);
    if (!found) {
      clearSessionCookie(req, res);
      return next();
    }
    const now = Date.now();
    const session = found.session;
    if (
      now - session.lastSeenAt >= SESSION_TOUCH_INTERVAL_MS ||
      session.expiresAt - now < SESSION_TTL_MS - SESSION_TOUCH_INTERVAL_MS
    ) {
      const expiresAt = now + SESSION_TTL_MS;
      touchSession(tokenHash, { expiresAt, lastSeenAt: now });
      setSessionCookie(req, res, token, { expiresAt });
    }
    req.user = publicUser(found.user);
    req.sessionToken = token;
  } catch (err) {
    console.warn(`[auth] Could not check the session: ${err.message}`);
  }
  return next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in to continue.' });
  return next();
}

const rateBuckets = new Map();

function rateLimitKey(req, email) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return `${ip}|${email || '(blank)'}`;
}

/**
 * Records an attempt for this IP and email. Returns { allowed: false, retryAfterSeconds } after 10 tries in 15 minutes.
 */
export function checkAuthRateLimit(req, rawEmail) {
  const email = normalizeEmail(rawEmail);
  const key = rateLimitKey(req, email);
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (rateBuckets.get(key) || []).filter((time) => time > cutoff);
  if (recent.length >= RATE_LIMIT_MAX_ATTEMPTS) {
    rateBuckets.set(key, recent);
    const retryAfterMs = Math.max(1000, recent[0] + RATE_LIMIT_WINDOW_MS - now);
    return { allowed: false, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
  }
  recent.push(now);
  rateBuckets.set(key, recent);
  if (rateBuckets.size > 1000) {
    for (const [bucketKey, times] of rateBuckets) {
      if (!times.some((time) => time > cutoff)) rateBuckets.delete(bucketKey);
    }
  }
  return { allowed: true };
}

export function __resetRateLimitForTests() {
  rateBuckets.clear();
}
