import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  INDICES,
  getCandles,
  getLatestCandle,
  getChart,
  getOverview,
  getQuote,
  getQuotes,
  normalizeSymbol,
  searchSymbols,
} from './yahoo.js';
import { analyzeSymbol } from './analysis.js';
import { listDiscovery } from './discovery.js';
import { getIdeas } from './ideas.js';
import {
  createExtraIssue,
  getNewsletterIssue,
  getNewsletterState,
  startNewsletterScheduler,
  stopNewsletterScheduler,
} from './newsletters.js';
import { getMarketNews, getNewsForSymbols, getPerStockNews } from './news.js';
import { applyNewsPriority, planWatchlistNews } from './newsPriority.js';
import {
  MAX_WATCHLIST_NAME_LENGTH,
  MAX_WATCHLIST_SYMBOLS,
  MAX_WATCHLISTS,
  getDataDir,
  getState,
  getUserSettings,
  updateUserSettings,
} from './state.js';
import {
  addWatchlistSymbol,
  copyWatchlist,
  createWatchlist,
  deleteWatchlist,
  publicWatchlists,
  removeWatchlistSymbol,
  renameWatchlist,
  reorderWatchlists,
  resolveWatchlist,
} from './watchlists.js';
import {
  attachSession,
  checkAuthRateLimit,
  clearSessionCookie,
  endSession,
  loginUser,
  normalizeEmail,
  registerUser,
  requireAuth,
  setSessionCookie,
  startSession,
} from './auth.js';
import {
  ALERT_CHECK_INTERVAL_MS,
  createAlert,
  deleteAlert,
  getAlertCheckMeta,
  markNotificationsRead,
  resetAlert,
  runAlertCheck,
} from './alerts.js';
import {
  getPushConfig,
  getTotalPushDeviceCount,
  initializePush,
  registerPushSubscription,
  removePushSubscription,
  sendTestPush,
} from './push.js';
import {
  PORTFOLIO_REFRESH_MS,
  PORTFOLIO_SCREENSHOT_MAX_BYTES,
  buildPortfolioOverview,
} from './holdings.js';
import {
  addHolding,
  deleteHolding,
  getHoldings,
  importHoldings,
  updateHolding,
} from './portfolio.js';
import { parseHoldingsFromText } from './portfolioParser.js';
import { recognizeImageText } from './ocr.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const SHARE_TITLE = 'Market Pulse — Live Stock Tracker';
const SHARE_DESCRIPTION = 'Live watchlist, indicator-based analysis, market news, and price alerts.';

function firstHeaderValue(req, name) {
  const raw = req.get(name);
  if (!raw) return '';
  return String(raw).split(',')[0].trim();
}

function hostWithoutPort(hostHeader) {
  const value = String(hostHeader || '').trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value : value.slice(0, end + 1);
  }
  return value.split(':')[0];
}

function isLocalHost(hostHeader) {
  const hostname = hostWithoutPort(hostHeader);
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

function isSafeHostHeader(hostHeader) {
  return /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(hostHeader);
}

function normalizeOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return `${url.protocol}//${url.host}`;
  } catch {
    return '';
  }
}

function requestHost(req) {
  return firstHeaderValue(req, 'x-forwarded-host') || firstHeaderValue(req, 'host');
}

function requestProtocol(req) {
  const forwarded = firstHeaderValue(req, 'x-forwarded-proto').toLowerCase();
  if (forwarded === 'http' || forwarded === 'https') return forwarded;
  if (req.socket?.encrypted) return 'https';
  if (IS_PRODUCTION && !isLocalHost(requestHost(req))) return 'https';
  return 'http';
}

function getPublicOrigin(req) {
  const configured = normalizeOrigin(process.env.PUBLIC_URL);
  if (configured) return configured;
  const host = requestHost(req);
  if (isSafeHostHeader(host) && !isLocalHost(host)) {
    return `${requestProtocol(req)}://${host.toLowerCase()}`;
  }
  const renderUrl = normalizeOrigin(process.env.RENDER_EXTERNAL_URL);
  if (renderUrl) return renderUrl;
  if (isSafeHostHeader(host)) {
    return `${requestProtocol(req)}://${host.toLowerCase()}`;
  }
  return '';
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildShareMetaTags(req) {
  const origin = getPublicOrigin(req);
  const tags = [
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="Market Pulse" />',
    `<meta property="og:title" content="${escapeHtml(SHARE_TITLE)}" />`,
    `<meta property="og:description" content="${escapeHtml(SHARE_DESCRIPTION)}" />`,
    '<meta name="twitter:card" content="summary" />',
  ];
  if (origin) {
    const safeOrigin = escapeHtml(origin);
    tags.unshift(
      `<link rel="canonical" href="${safeOrigin}/" />`,
      `<meta property="og:url" content="${safeOrigin}/" />`,
      `<meta property="og:image" content="${safeOrigin}/icons/icon-512.png" />`
    );
  }
  return tags.join('\n    ');
}

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
const screenshotUpload = express.raw({ type: () => true, limit: PORTFOLIO_SCREENSHOT_MAX_BYTES });

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (IS_PRODUCTION) {
    const forwardedProto = firstHeaderValue(req, 'x-forwarded-proto').toLowerCase();
    const host = requestHost(req);
    if (
      forwardedProto === 'http' &&
      !isLocalHost(host) &&
      isSafeHostHeader(host) &&
      req.path !== '/api/health'
    ) {
      return res.redirect(308, `https://${host.toLowerCase()}${req.originalUrl}`);
    }
    if (forwardedProto === 'https' || req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  }
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function looksNotFound(message) {
  return /not found|no chart data|no price history|no data|no market data|no quote|has no quote|delisted|invalid symbol|404/i.test(
    String(message || '')
  );
}

function parseSymbolParam(raw) {
  const symbol = normalizeSymbol(raw);
  if (!symbol) {
    const err = new Error('Enter a valid ticker symbol.');
    err.status = 400;
    throw err;
  }
  return symbol;
}

function parseSymbolsList(raw) {
  if (!raw) return [];
  const pieces = Array.isArray(raw) ? raw : String(raw).split(',');
  const seen = new Set();
  const out = [];
  for (const piece of pieces) {
    const symbol = normalizeSymbol(piece);
    if (symbol && !seen.has(symbol)) {
      seen.add(symbol);
      out.push(symbol);
    }
  }
  return out;
}

function rejectRateLimited(res, limit) {
  res.setHeader('Retry-After', String(limit.retryAfterSeconds));
  return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes and try again.' });
}

// Every API request can read the session cookie. Only /api/auth/* and /api/health work without it.
app.use('/api', attachSession);

// ---------- Health ----------
app.get('/api/health', (req, res) => {
  const push = initializePush();
  res.json({
    ok: true,
    name: 'Market Pulse',
    time: Date.now(),
    alertChecker: getAlertCheckMeta(),
    push: { enabled: push.enabled },
  });
});

// ---------- Accounts and sessions ----------
app.post(
  '/api/auth/register',
  asyncRoute(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const limit = checkAuthRateLimit(req, email);
    if (!limit.allowed) return rejectRateLimited(res, limit);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = await registerUser(email, password);
    const session = startSession(user.id);
    setSessionCookie(req, res, session.token, { expiresAt: session.expiresAt });
    return res.status(201).json({ user });
  })
);

app.post(
  '/api/auth/login',
  asyncRoute(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const limit = checkAuthRateLimit(req, email);
    if (!limit.allowed) return rejectRateLimited(res, limit);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = await loginUser(email, password);
    const session = startSession(user.id);
    setSessionCookie(req, res, session.token, { expiresAt: session.expiresAt });
    return res.json({ user });
  })
);

app.post('/api/auth/logout', (req, res) => {
  if (req.sessionToken) endSession(req.sessionToken);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/session', (req, res) => {
  res.json({ user: req.user || null });
});

// All other API routes need a signed-in user.
app.use('/api', requireAuth);

// ---------- Settings ----------
function updateSettingsHandler(req, res) {
  const value = req.body?.streamerMode;
  if (typeof value !== 'boolean') {
    return res.status(400).json({ error: 'Streamer mode must be on or off.' });
  }
  return res.json(updateUserSettings(req.user.id, { streamerMode: value }));
}

app.get('/api/settings', (req, res) => {
  res.json(getUserSettings(req.user.id));
});

app.put('/api/settings', updateSettingsHandler);
app.patch('/api/settings', updateSettingsHandler);

// ---------- Watchlists ----------
function watchlistIdFromRequest(req, source = 'all') {
  const fromQuery = typeof req.query?.watchlistId === 'string' ? req.query.watchlistId.trim() : '';
  const fromBody = typeof req.body?.watchlistId === 'string' ? req.body.watchlistId.trim() : '';
  if (source === 'query') return fromQuery;
  if (source === 'body') return fromBody;
  return fromBody || fromQuery;
}

async function addSymbolToWatchlist(req, res, rawSymbol, watchlistId) {
  const symbol = parseSymbolParam(rawSymbol);
  const state = getState(req.user.id);
  const rawId = typeof watchlistId === 'string' ? watchlistId.trim() : '';
  const list = resolveWatchlist(state.watchlists, rawId, { fallback: !rawId });
  if (list.symbols.includes(symbol)) {
    return res.json({
      added: false,
      alreadyExists: true,
      symbols: [...list.symbols],
      watchlist: copyWatchlist(list),
      watchlists: publicWatchlists(state.watchlists),
    });
  }
  if (list.symbols.length >= MAX_WATCHLIST_SYMBOLS) {
    const err = new Error(`This watchlist is full (${MAX_WATCHLIST_SYMBOLS} symbols). Remove one first.`);
    err.status = 400;
    throw err;
  }
  let quote;
  try {
    quote = await getQuote(symbol);
  } catch (err) {
    const wrapped = new Error(
      looksNotFound(err.message)
        ? `No market data was found for ${symbol}. Check the symbol and try again.`
        : `Market data is unavailable for ${symbol} right now. Try again.`
    );
    wrapped.status = looksNotFound(err.message) ? 404 : 502;
    throw wrapped;
  }
  const result = addWatchlistSymbol(req.user.id, list.id, symbol);
  return res.json({ ...result, quote });
}

app.get('/api/watchlists', (req, res) => {
  const state = getState(req.user.id);
  res.json({
    watchlists: publicWatchlists(state.watchlists),
    maxWatchlists: MAX_WATCHLISTS,
    maxSymbols: MAX_WATCHLIST_SYMBOLS,
    maxNameLength: MAX_WATCHLIST_NAME_LENGTH,
  });
});

app.post('/api/watchlists', (req, res) => {
  res.status(201).json(createWatchlist(req.user.id, req.body?.name));
});

app.put('/api/watchlists/order', (req, res) => {
  res.json(reorderWatchlists(req.user.id, req.body?.ids));
});

app.patch('/api/watchlists/:id', (req, res) => {
  res.json(renameWatchlist(req.user.id, req.params.id, req.body?.name));
});

app.delete('/api/watchlists/:id', (req, res) => {
  res.json(deleteWatchlist(req.user.id, req.params.id));
});

app.post(
  '/api/watchlists/:id/symbols',
  asyncRoute(async (req, res) => {
    await addSymbolToWatchlist(req, res, req.body?.symbol, req.params.id);
  })
);

app.delete(
  '/api/watchlists/:id/symbols/:symbol',
  asyncRoute(async (req, res) => {
    const symbol = parseSymbolParam(req.params.symbol);
    res.json(removeWatchlistSymbol(req.user.id, req.params.id, symbol));
  })
);

// Old single-watchlist routes keep working. Without an id they use the first list.
app.get(
  '/api/watchlist',
  asyncRoute(async (req, res) => {
    const state = getState(req.user.id);
    const current = resolveWatchlist(state.watchlists, watchlistIdFromRequest(req, 'query'), { fallback: true });
    const symbols = [...current.symbols];
    const indexSymbols = INDICES.map((index) => index.symbol);
    const { quotes: quoteMap, errors } = await getQuotes([...symbols, ...indexSymbols]);
    const quotes = symbols.map((symbol) => quoteMap.get(symbol)).filter(Boolean);
    const failed = symbols
      .filter((symbol) => !quoteMap.has(symbol))
      .map((symbol) => ({ symbol, error: errors.get(symbol)?.message || 'Quote unavailable' }));
    const indices = INDICES.map((index) => {
      const quote = quoteMap.get(index.symbol);
      if (!quote) return null;
      return {
        symbol: index.symbol,
        label: index.label,
        price: quote.price,
        change: quote.change,
        changePercent: quote.changePercent,
        marketState: quote.marketState,
      };
    }).filter(Boolean);
    res.json({
      watchlist: copyWatchlist(current),
      watchlists: publicWatchlists(state.watchlists),
      symbols,
      quotes,
      failed,
      indices,
      marketState: indices[0]?.marketState || quotes[0]?.marketState || 'Market data',
      source: quotes[0]?.source || 'Yahoo Finance',
      updatedAt: Date.now(),
      refreshMs: 5000,
    });
  })
);

app.post(
  '/api/watchlist',
  asyncRoute(async (req, res) => {
    await addSymbolToWatchlist(req, res, req.body?.symbol, watchlistIdFromRequest(req, 'body'));
  })
);

app.delete(
  '/api/watchlist/:symbol',
  asyncRoute(async (req, res) => {
    const symbol = parseSymbolParam(req.params.symbol);
    const state = getState(req.user.id);
    const rawId = watchlistIdFromRequest(req);
    const list = resolveWatchlist(state.watchlists, rawId, { fallback: !rawId });
    res.json(removeWatchlistSymbol(req.user.id, list.id, symbol));
  })
);

// ---------- Discovery (Browse list for leveraged, inverse and factor funds) ----------
app.get('/api/discovery', (req, res) => {
  res.json(listDiscovery());
});

// ---------- Stock ideas (buy and short lists built from live data) ----------
app.get(
  '/api/ideas',
  asyncRoute(async (req, res) => {
    res.json(await getIdeas());
  })
);

// ---------- Newsletter (daily issue after the close, one personal issue per user, one extra per day) ----------
app.get(
  '/api/newsletters',
  asyncRoute(async (req, res) => {
    res.json(await getNewsletterState(req.user.id));
  })
);

app.post(
  '/api/newsletters/extra',
  asyncRoute(async (req, res) => {
    const issue = await createExtraIssue(req.user.id);
    const state = await getNewsletterState(req.user.id);
    res.status(201).json({ ...state, createdIssueId: issue.id });
  })
);

app.get(
  '/api/newsletters/issues/:id',
  asyncRoute(async (req, res) => {
    res.json({ issue: await getNewsletterIssue(req.user.id, req.params.id) });
  })
);

// ---------- Search ----------
app.get(
  '/api/search',
  asyncRoute(async (req, res) => {
    const query = String(req.query.q || '').trim();
    if (!query) return res.json({ results: [] });
    let results = [];
    try {
      results = await searchSymbols(query);
    } catch (err) {
      console.warn(`[search] Yahoo search failed: ${err.message}`);
    }
    if (!results.length) {
      const direct = normalizeSymbol(query);
      if (direct) {
        try {
          const quote = await getQuote(direct);
          results = [
            {
              symbol: direct,
              name: quote.name,
              exchange: quote.exchange,
              type: quote.instrumentType || 'EQUITY',
              typeLabel:
                quote.instrumentType === 'CRYPTOCURRENCY'
                  ? 'Crypto'
                  : quote.instrumentType === 'ETF'
                    ? 'ETF'
                    : quote.instrumentType === 'INDEX'
                      ? 'Index'
                      : 'Stock',
              sector: '',
            },
          ];
        } catch {
          results = [];
        }
      }
    }
    res.json({ results });
  })
);

// ---------- Stock detail ----------
app.get(
  '/api/stocks/:symbol/overview',
  asyncRoute(async (req, res) => {
    const symbol = parseSymbolParam(req.params.symbol);
    try {
      const overview = await getOverview(symbol);
      const state = getState(req.user.id);
      const current = resolveWatchlist(state.watchlists, watchlistIdFromRequest(req, 'query'), { fallback: true });
      res.json({ ...overview, inWatchlist: current.symbols.includes(overview.symbol) });
    } catch (err) {
      const wrapped = new Error(
        looksNotFound(err.message)
          ? `No market data was found for ${symbol}. Check the symbol.`
          : `Could not load market data for ${symbol}: ${err.message}`
      );
      wrapped.status = looksNotFound(err.message) ? 404 : 502;
      throw wrapped;
    }
  })
);

app.get(
  '/api/stocks/:symbol/chart',
  asyncRoute(async (req, res) => {
    const symbol = parseSymbolParam(req.params.symbol);
    const range = typeof req.query.range === 'string' ? req.query.range.toLowerCase() : '1d';
    try {
      const chart = await getChart(symbol, range);
      res.json(chart);
    } catch (err) {
      const wrapped = new Error(err.message || 'Chart data is unavailable.');
      wrapped.status = /Unsupported chart range/.test(err.message) ? 400 : 502;
      throw wrapped;
    }
  })
);

app.get(
  '/api/stocks/:symbol/candles/latest',
  asyncRoute(async (req, res) => {
    const symbol = parseSymbolParam(req.params.symbol);
    const timeframe = typeof req.query.timeframe === 'string' ? req.query.timeframe.toLowerCase() : '10s';
    try {
      const latest = await getLatestCandle(symbol, timeframe);
      res.json(latest);
    } catch (err) {
      const wrapped = new Error(
        err.status === 400
          ? err.message
          : looksNotFound(err.message)
            ? `No chart data was found for ${symbol}.`
            : err.message || `Chart data is unavailable for ${symbol} right now.`
      );
      wrapped.status = err.status === 400 ? 400 : looksNotFound(err.message) ? 404 : 502;
      throw wrapped;
    }
  })
);

app.get(
  '/api/stocks/:symbol/candles',
  asyncRoute(async (req, res) => {
    const symbol = parseSymbolParam(req.params.symbol);
    const timeframe = typeof req.query.timeframe === 'string' ? req.query.timeframe.toLowerCase() : '1d';
    try {
      const candles = await getCandles(symbol, timeframe);
      res.json(candles);
    } catch (err) {
      const wrapped = new Error(
        err.status === 400
          ? err.message
          : looksNotFound(err.message)
            ? `No chart data was found for ${symbol}.`
            : err.message || `Chart data is unavailable for ${symbol} right now.`
      );
      wrapped.status = err.status === 400 ? 400 : looksNotFound(err.message) ? 404 : 502;
      throw wrapped;
    }
  })
);

app.get(
  '/api/stocks/:symbol/analysis',
  asyncRoute(async (req, res) => {
    const symbol = parseSymbolParam(req.params.symbol);
    try {
      const analysis = await analyzeSymbol(symbol);
      res.json(analysis);
    } catch (err) {
      const wrapped = new Error(
        looksNotFound(err.message) ? `No analysis data is available for ${symbol}.` : err.message || 'Analysis unavailable.'
      );
      wrapped.status = looksNotFound(err.message) ? 404 : 502;
      throw wrapped;
    }
  })
);

app.get(
  '/api/analyses',
  asyncRoute(async (req, res) => {
    let symbols;
    if (typeof req.query.symbols === 'string' && req.query.symbols.trim()) {
      symbols = parseSymbolsList(req.query.symbols).slice(0, 15);
    } else {
      symbols = [...getState(req.user.id).watchlists[0].symbols].slice(0, 15);
    }
    const settled = await Promise.allSettled(symbols.map((symbol) => analyzeSymbol(symbol)));
    const analyses = [];
    const failed = [];
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') analyses.push(result.value);
      else failed.push({ symbol: symbols[index], error: result.reason?.message || 'Analysis unavailable' });
    });
    res.json({ analyses, failed, symbols, updatedAt: Date.now() });
  })
);

// ---------- News ----------
app.get(
  '/api/news',
  asyncRoute(async (req, res) => {
    const symbolParam = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : '';
    const symbolsParam = typeof req.query.symbols === 'string' ? req.query.symbols.trim() : '';
    const scope = typeof req.query.scope === 'string' ? req.query.scope : '';

    if (symbolParam) {
      const symbol = parseSymbolParam(symbolParam);
      try {
        const items = await getPerStockNews(symbol);
        return res.json({ scope: 'stock', symbol, items, updatedAt: Date.now() });
      } catch (err) {
        const wrapped = new Error(err.message || `News is unavailable for ${symbol} right now.`);
        wrapped.status = 502;
        throw wrapped;
      }
    }

    if (symbolsParam) {
      const symbols = parseSymbolsList(symbolsParam).slice(0, 12);
      const result = await getNewsForSymbols(symbols);
      return res.json({ scope: 'symbols', symbols: result.symbols, items: result.items, failed: result.failed, updatedAt: Date.now() });
    }

    if (scope === 'watchlist') {
      const watchlists = getState(req.user.id).watchlists;
      const plan = planWatchlistNews(watchlists);
      if (!plan.symbols.length) {
        return res.json({
          scope: 'watchlist',
          symbols: [],
          items: [],
          failed: [],
          lists: plan.lists,
          updatedAt: Date.now(),
        });
      }
      const result = await getNewsForSymbols(plan.symbols, { limit: 0 });
      const items = applyNewsPriority(result.items, plan, { multiList: watchlists.length > 1 });
      return res.json({
        scope: 'watchlist',
        symbols: result.symbols,
        items,
        failed: result.failed,
        lists: plan.lists,
        updatedAt: Date.now(),
      });
    }

    try {
      const items = await getMarketNews();
      res.json({ scope: 'market', items, updatedAt: Date.now() });
    } catch (err) {
      const wrapped = new Error(err.message || 'Market news is unavailable right now.');
      wrapped.status = 502;
      throw wrapped;
    }
  })
);

// ---------- Portfolio ----------
function portfolioHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function imageKind(buffer) {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  return null;
}

async function handleScreenshotImport(req, res) {
  const contentType = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'image/png' && contentType !== 'image/jpeg' && contentType !== 'image/jpg') {
    throw portfolioHttpError(400, 'Choose a PNG or JPG screenshot.');
  }
  const buffer = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buffer || buffer.length === 0) {
    throw portfolioHttpError(400, 'Choose a screenshot to import.');
  }
  if (buffer.length > PORTFOLIO_SCREENSHOT_MAX_BYTES) {
    throw portfolioHttpError(413, 'That image is too large. Use a PNG or JPG screenshot up to 10 MB.');
  }
  if (!imageKind(buffer)) {
    throw portfolioHttpError(400, 'That file is not a PNG or JPG image. Choose a screenshot in PNG or JPG format.');
  }
  let text = '';
  try {
    text = await recognizeImageText(buffer);
  } catch (err) {
    const wrapped = new Error(err.message || 'The screenshot could not be read right now. Try again or enter the holdings by hand.');
    wrapped.status = Number(err.status) || 502;
    throw wrapped;
  }
  const rows = parseHoldingsFromText(text);
  const rawText = String(text || '').slice(0, 20000);
  return res.json({
    rows,
    rawText,
    message: rows.length
      ? null
      : 'We could not read any holdings from this screenshot. Enter them by hand instead.',
  });
}

// While streamer mode is on, no portfolio holdings, positions or values are sent to the page.
function streamerModeOn(req) {
  return getUserSettings(req.user.id).streamerMode === true;
}

function streamerPortfolioBlocked(res) {
  return res.status(409).json({ error: 'Streamer mode is on. Turn it off in Settings to change your portfolio.' });
}

function redactedPortfolioList() {
  return { streamerMode: true, hidden: true, holdings: [], updatedAt: Date.now() };
}

function redactedPortfolioOverview() {
  return {
    streamerMode: true,
    hidden: true,
    holdings: [],
    positions: [],
    missing: [],
    summary: null,
    updatedAt: Date.now(),
    refreshMs: PORTFOLIO_REFRESH_MS,
  };
}

app.get('/api/portfolio', (req, res) => {
  if (streamerModeOn(req)) return res.json(redactedPortfolioList());
  res.json({ holdings: getHoldings(req.user.id), updatedAt: Date.now() });
});

app.get(
  '/api/portfolio/overview',
  asyncRoute(async (req, res) => {
    if (streamerModeOn(req)) return res.json(redactedPortfolioOverview());
    const holdings = getHoldings(req.user.id);
    let quotes = new Map();
    if (holdings.length) {
      try {
        const symbols = [...new Set(holdings.map((holding) => holding.symbol))];
        const result = await getQuotes(symbols);
        quotes = result.quotes;
      } catch (err) {
        console.warn(`[portfolio] live quotes failed: ${err.message}`);
      }
    }
    res.json(buildPortfolioOverview(holdings, quotes));
  })
);

app.post('/api/portfolio', (req, res) => {
  if (streamerModeOn(req)) return streamerPortfolioBlocked(res);
  res.status(201).json(addHolding(req.user.id, req.body || {}));
});

app.post('/api/portfolio/import', (req, res) => {
  if (streamerModeOn(req)) return streamerPortfolioBlocked(res);
  res.status(201).json(importHoldings(req.user.id, req.body?.rows));
});

app.post('/api/portfolio/import/screenshot', (req, res, next) => {
  if (streamerModeOn(req)) return streamerPortfolioBlocked(res);
  screenshotUpload(req, res, (err) => {
    if (err) {
      if (err.type === 'entity.too.large' || err.status === 413) {
        return res
          .status(413)
          .json({ error: 'That image is too large. Use a PNG or JPG screenshot up to 10 MB.' });
      }
      return next(err);
    }
    return handleScreenshotImport(req, res).catch(next);
  });
});

app.put('/api/portfolio/:id', (req, res) => {
  if (streamerModeOn(req)) return streamerPortfolioBlocked(res);
  res.json(updateHolding(req.user.id, req.params.id, req.body || {}));
});

app.delete('/api/portfolio/:id', (req, res) => {
  if (streamerModeOn(req)) return streamerPortfolioBlocked(res);
  res.json(deleteHolding(req.user.id, req.params.id));
});

// ---------- Alerts and notifications ----------
app.get('/api/alerts', (req, res) => {
  const userId = req.user.id;
  const state = getState(userId);
  const alerts = [...state.alerts].sort(
    (a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)) || b.createdAt - a.createdAt
  );
  res.json({
    alerts,
    notifications: state.notifications,
    unreadCount: state.notifications.filter((item) => !item.read).length,
    meta: getAlertCheckMeta(),
    push: getPushConfig(userId),
    serverTime: Date.now(),
  });
});

app.post(
  '/api/alerts',
  asyncRoute(async (req, res) => {
    const alert = await createAlert(req.user.id, req.body || {});
    res.status(201).json({ alert });
    // Evaluate right away in the background so clear-cut conditions fire without waiting for the timer.
    runAlertCheck({ userId: req.user.id }).catch((err) => console.warn(`[alerts] immediate check failed: ${err.message}`));
  })
);

app.post(
  '/api/alerts/check',
  asyncRoute(async (req, res) => {
    const result = await runAlertCheck({ userId: req.user.id });
    res.json(result);
  })
);

app.post(
  '/api/alerts/:id/reset',
  asyncRoute(async (req, res) => {
    const alert = await resetAlert(req.user.id, req.params.id);
    res.json({ alert });
    runAlertCheck({ userId: req.user.id }).catch((err) => console.warn(`[alerts] check after reset failed: ${err.message}`));
  })
);

app.delete(
  '/api/alerts/:id',
  asyncRoute(async (req, res) => {
    res.json(deleteAlert(req.user.id, req.params.id));
  })
);

app.post('/api/notifications/read', (req, res) => {
  const id = typeof req.body?.id === 'string' && req.body.id ? req.body.id : null;
  const result = markNotificationsRead(req.user.id, id);
  res.json(result);
});

// ---------- Web push subscriptions ----------
app.get('/api/push/config', (req, res) => {
  res.json(getPushConfig(req.user.id));
});

app.post(
  '/api/push/subscribe',
  asyncRoute(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const subscription = body.subscription && typeof body.subscription === 'object' ? body.subscription : body;
    const result = registerPushSubscription(req.user.id, subscription, {
      previousEndpoint: typeof body.previousEndpoint === 'string' ? body.previousEndpoint : null,
      userAgent: typeof req.get('user-agent') === 'string' ? req.get('user-agent') : '',
    });
    res.status(201).json(result);
  })
);

app.delete(
  '/api/push/subscribe',
  asyncRoute(async (req, res) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    res.json(removePushSubscription(req.user.id, endpoint));
  })
);

app.post(
  '/api/push/test',
  asyncRoute(async (req, res) => {
    const result = await sendTestPush(req.user.id);
    res.json(result);
  })
);

// Unknown API routes must return JSON, never the SPA HTML.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

// ---------- Frontend static files ----------
function sendAppHtml(req, res) {
  const indexFile = path.join(DIST_DIR, 'index.html');
  let html;
  try {
    html = fs.readFileSync(indexFile, 'utf8');
  } catch {
    return res
      .status(503)
      .type('text/plain')
      .send('Market Pulse frontend is not built yet. Run "npm run build" and restart the server.');
  }
  const meta = buildShareMetaTags(req);
  if (meta && html.includes('</head>')) {
    html = html.replace(/\s*<\/head>/i, `\n    ${meta}\n  </head>`);
  }
  res.setHeader('Cache-Control', 'no-cache');
  return res.type('html').send(html);
}

app.get('/index.html', (req, res) => sendAppHtml(req, res));

if (fs.existsSync(DIST_DIR)) {
  app.use(
    express.static(DIST_DIR, {
      index: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest') || filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    })
  );
}

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  return sendAppHtml(req, res);
});

// JSON error handler.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err.status) || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.warn(`[api] ${req.method} ${req.originalUrl} failed: ${err.message}`);
  return res.status(status).json({ error: err.message || 'Something went wrong.' });
});

// ---------- Background alert checker (runs without any browser open) ----------
let alertTimer = null;
function startAlertTimer() {
  if (alertTimer) return;
  alertTimer = setInterval(() => {
    runAlertCheck()
      .then((result) => {
        if (result.triggered?.length) {
          for (const item of result.triggered) console.log(`[alerts] triggered: ${item.title}`);
        }
      })
      .catch((err) => console.warn(`[alerts] background check failed: ${err.message}`));
  }, ALERT_CHECK_INTERVAL_MS);
  setTimeout(() => {
    runAlertCheck().catch((err) => console.warn(`[alerts] startup check failed: ${err.message}`));
  }, 1500);
}

const pushStartup = initializePush();

export function startServer({ port = PORT, host = HOST } = {}) {
  if (pushStartup.enabled) {
    console.log(
      `[push] Web push ready (VAPID keys from ${pushStartup.source}). Registered devices: ${getTotalPushDeviceCount()}.`
    );
  }
  const server = app.listen(port, host, () => {
    console.log(`Market Pulse server listening on ${host}:${port} (${IS_PRODUCTION ? 'production' : 'development'}).`);
    console.log(`Data directory: ${getDataDir()}`);
    console.log(`Alert checker runs every ${Math.round(ALERT_CHECK_INTERVAL_MS / 1000)} seconds.`);
    startAlertTimer();
    startNewsletterScheduler();
  });

  // Warm the Ideas cache in the background so the first visit to the tab is quick.
  getIdeas()
    .then((snapshot) => {
      console.log(
        `[ideas] Scanned ${snapshot.scanned} stocks: ${snapshot.buyCount} buy and ${snapshot.shortCount} short matches.`
      );
    })
    .catch((err) => console.warn(`[ideas] Warmup skipped: ${err.message}`));

  function shutdown(signal) {
    console.log(`Received ${signal}. Shutting down.`);
    if (alertTimer) clearInterval(alertTimer);
    stopNewsletterScheduler();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  }
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) startServer();
