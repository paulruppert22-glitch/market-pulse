import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getCnbcIdeaQuotes, getCnbcSeries } from './cnbc.js';
import { IDEA_UNIVERSE } from './ideas.js';
import { getMarketNews, getPerStockNews } from './news.js';
import { getDataDir, getState, getUserSettings, listUsers } from './state.js';
import { getDaily, INDICES } from './yahoo.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const NEWSLETTER_REFRESH_MS = 60 * 1000;
export const NEWSLETTER_SCHEDULER_MS = 5 * 60 * 1000;
export const MAX_PERSONAL_SYMBOLS = 24;
export const MAX_ISSUES_PER_USER = 60;
export const MOVER_MIN_PERCENT = 3;
export const MOVER_LIMIT = 5;
export const MARKET_NEWS_LIMIT = 6;
export const PERSONAL_NEWS_LIMIT = 2;
export const CLOSE_READY_MINUTES = 15;

export const NEWSLETTER_DISCLAIMER = 'For information only. This is not financial advice.';
export const EMAIL_NOTE = 'Email sending is not set up yet. Your issues appear here in the app.';

const DAY_MS = 24 * 60 * 60 * 1000;
const BARS_CONCURRENCY = 10;
const NEWS_CONCURRENCY = 4;

// Sector moves use the SPDR sector funds as real, easy-to-quote proxies.
export const SECTOR_ETFS = [
  { symbol: 'XLK', label: 'Technology' },
  { symbol: 'XLF', label: 'Financials' },
  { symbol: 'XLE', label: 'Energy' },
  { symbol: 'XLV', label: 'Health care' },
  { symbol: 'XLY', label: 'Consumer discretionary' },
  { symbol: 'XLP', label: 'Consumer staples' },
  { symbol: 'XLI', label: 'Industrials' },
  { symbol: 'XLB', label: 'Materials' },
  { symbol: 'XLRE', label: 'Real estate' },
  { symbol: 'XLU', label: 'Utilities' },
  { symbol: 'XLC', label: 'Communication services' },
];

export const MARKET_INDICES = INDICES.map((item) => ({ symbol: item.symbol, label: item.label }));

// Well-known US stocks plus the niche list from the Ideas tab. The scan looks for the biggest
// one-day movers across these names. Edit the large-cap list to change the scan.
export const LARGE_CAP_SYMBOLS = [
  'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO',
  'JPM', 'V', 'MA', 'JNJ', 'WMT', 'PG', 'UNH', 'HD',
  'DIS', 'NFLX', 'AMD', 'INTC', 'CRM', 'ORCL', 'ADBE', 'CSCO',
  'PFE', 'KO', 'PEP', 'XOM', 'CVX', 'BA', 'CAT', 'GE',
  'GM', 'F', 'T', 'VZ', 'COST', 'MCD', 'NKE', 'SBUX',
  'PYPL', 'UBER', 'PLTR', 'COIN', 'MU', 'QCOM', 'TXN', 'IBM',
  'GS', 'MS', 'BAC', 'WFC', 'C',
];

export const MOVERS_UNIVERSE = Array.from(new Set([...LARGE_CAP_SYMBOLS, ...IDEA_UNIVERSE]));

export const MARKET_NOTES = [
  'Sector moves use the SPDR sector funds: XLK, XLF, XLE, XLV, XLY, XLP, XLI, XLB, XLRE, XLU and XLC.',
  `Movers come from the ${MOVERS_UNIVERSE.length}-stock Market Pulse scan list: large US companies plus the small and mid caps from the Ideas list. A notable move is ${MOVER_MIN_PERCENT}% or more in one day.`,
];

// NYSE full-day holidays and early-close days (1:00 PM ET). Data checks step back if a date is missing.
export const NYSE_HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19',
  '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18',
  '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

export const NYSE_EARLY_CLOSES = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);

// ---------------------------------------------------------------------------
// US Eastern date and time helpers
// ---------------------------------------------------------------------------

const etPartsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function etDateTimeParts(ms = Date.now()) {
  const parts = Object.fromEntries(etPartsFormatter.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: parts.weekday,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute),
  };
}

export function etDateKey(ms = Date.now()) {
  return etDateTimeParts(ms).dateKey;
}

function dateKeyToUtcMs(dateKey) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  return Date.UTC(year, month - 1, day, 12, 0, 0);
}

export function addDaysKey(dateKey, days) {
  const next = new Date(dateKeyToUtcMs(dateKey) + days * DAY_MS);
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

export function dayOfWeekKey(dateKey) {
  return new Date(dateKeyToUtcMs(dateKey)).getUTCDay();
}

export function isTradingDay(dateKey) {
  const day = dayOfWeekKey(dateKey);
  return day >= 1 && day <= 5 && !NYSE_HOLIDAYS.has(dateKey);
}

export function previousTradingDate(dateKey) {
  let cursor = addDaysKey(dateKey, -1);
  let guard = 0;
  while (!isTradingDay(cursor) && guard < 30) {
    cursor = addDaysKey(cursor, -1);
    guard += 1;
  }
  return cursor;
}

/**
 * The newest US trading day whose regular session has closed and settled.
 * Before the close (or on a weekend/holiday) this is the previous trading day.
 */
export function latestCompletedTradingDate(now = Date.now()) {
  const parts = etDateTimeParts(now);
  const cursor = parts.dateKey;
  if (isTradingDay(cursor)) {
    const closeMinutes = NYSE_EARLY_CLOSES.has(cursor) ? 13 * 60 : 16 * 60;
    if (parts.minutes >= closeMinutes + CLOSE_READY_MINUTES) return cursor;
  }
  return previousTradingDate(cursor);
}

/**
 * Converts an Eastern wall-clock time on a date to a UTC timestamp in ms.
 * Handles DST changes by measuring the real Eastern time of a first guess and correcting it.
 */
export function etWallTimeToMs(dateKey, hour = 0, minute = 0) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = wanted;
  for (let i = 0; i < 4; i += 1) {
    const actualParts = etDateTimeParts(guess);
    const actual = Date.UTC(
      actualParts.year,
      actualParts.month - 1,
      actualParts.day,
      actualParts.hour,
      actualParts.minute,
      0
    );
    const diff = wanted - actual;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function nextEtMidnight(now = Date.now()) {
  return etWallTimeToMs(addDaysKey(etDateKey(now), 1), 0, 0);
}

export function formatDateLabel(dateKey) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(Date.UTC(year, month - 1, day, 12, 0, 0)));
}

export function formatEtTimeLabel(ms) {
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ms));
  return `${time} ET`;
}

// Example: "Thursday, December 24 at 12:00 AM ET"
export function formatEtDayTimeLabel(ms) {
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ms));
  return `${text} ET`;
}

// ---------------------------------------------------------------------------
// Small formatting helpers
// ---------------------------------------------------------------------------

function round2(value) {
  return Math.round(value * 100) / 100;
}

function fmtIndexValue(value) {
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtPct(value) {
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${Math.abs(value).toFixed(2)}%`;
}

function joinClauses(items) {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function moverLabel(mover) {
  if (!mover) return '';
  return mover.name && mover.name !== mover.symbol ? `${mover.name} (${mover.symbol})` : mover.symbol;
}

async function mapWithConcurrency(items, limit, worker) {
  const list = [...items];
  let next = 0;
  async function run() {
    while (next < list.length) {
      const index = next;
      next += 1;
      await worker(list[index], index);
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, () => run());
  await Promise.all(workers);
}

// ---------------------------------------------------------------------------
// Daily bars and day moves
// ---------------------------------------------------------------------------

export function seriesToBars(series) {
  const closes = Array.isArray(series?.closes) ? series.closes : [];
  const timestamps = Array.isArray(series?.timestamps) ? series.timestamps : [];
  const count = Math.min(closes.length, timestamps.length);
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const close = Number(closes[i]);
    const timestamp = Number(timestamps[i]);
    if (!Number.isFinite(close) || close <= 0 || !Number.isFinite(timestamp)) continue;
    const volume = Number(series?.volumes?.[i]);
    bars.push({ date: etDateKey(timestamp * 1000), close, volume: Number.isFinite(volume) ? volume : null });
  }
  bars.sort((a, b) => a.date.localeCompare(b.date));
  return bars;
}

/**
 * Close and one-day move for the bar on dateKey, using the close of the bar before it.
 * Returns null when there is no bar for that exact date or no earlier bar to compare.
 */
export function barMoveOnDate(bars, dateKey) {
  if (!Array.isArray(bars) || bars.length < 2) return null;
  let index = -1;
  for (let i = bars.length - 1; i >= 0; i -= 1) {
    if (bars[i].date <= dateKey) {
      index = i;
      break;
    }
  }
  if (index <= 0 || bars[index].date !== dateKey) return null;
  const close = bars[index].close;
  const previousClose = bars[index - 1].close;
  if (!(close > 0) || !(previousClose > 0)) return null;
  return {
    date: dateKey,
    close,
    previousClose,
    change: close - previousClose,
    changePercent: (close / previousClose - 1) * 100,
  };
}

/**
 * Loads one year of daily bars per symbol. CNBC is the primary source (fast, one request per
 * symbol); the same Yahoo-first helper as the stock page is the backup.
 */
async function loadBarsForSymbols(symbols) {
  const unique = Array.from(new Set((symbols || []).map((symbol) => String(symbol || '').trim().toUpperCase()).filter(Boolean)));
  const result = new Map();
  await mapWithConcurrency(unique, BARS_CONCURRENCY, async (symbol) => {
    try {
      const series = await getCnbcSeries(symbol, '1y');
      const bars = seriesToBars(series);
      if (bars.length >= 2) {
        result.set(symbol, { bars, source: 'CNBC' });
        return;
      }
    } catch {
      // Try the stock-page backup below.
    }
    try {
      const series = await getDaily(symbol);
      const bars = seriesToBars(series);
      if (bars.length >= 2) result.set(symbol, { bars, source: 'Yahoo Finance' });
    } catch {
      // Leave the symbol out. The issue states that data was missing.
    }
  });
  return result;
}

// ---------------------------------------------------------------------------
// Pure builders (also used by tests)
// ---------------------------------------------------------------------------

export function buildMovers(rows, { minPercent = MOVER_MIN_PERCENT, limit = MOVER_LIMIT } = {}) {
  const clean = (rows || [])
    .filter(
      (row) =>
        row &&
        row.symbol &&
        Number.isFinite(row.price) &&
        row.price > 0 &&
        Number.isFinite(row.changePercent)
    )
    .map((row) => ({
      symbol: row.symbol,
      name: row.name || row.symbol,
      price: row.price,
      changePercent: round2(row.changePercent),
    }));
  const gainers = clean
    .filter((row) => row.changePercent >= minPercent)
    .sort((a, b) => b.changePercent - a.changePercent || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);
  const losers = clean
    .filter((row) => row.changePercent <= -minPercent)
    .sort((a, b) => a.changePercent - b.changePercent || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);
  return {
    gainers,
    losers,
    scan: {
      scanned: clean.length,
      advancers: clean.filter((row) => row.changePercent > 0).length,
      decliners: clean.filter((row) => row.changePercent < 0).length,
    },
  };
}

export function toNewsItem(item) {
  return {
    id: String(item?.id || `${item?.source || 'news'}-${item?.link || item?.title || ''}`).slice(0, 300),
    title: String(item?.title || '').trim(),
    summary: String(item?.summary || '').trim().slice(0, 200),
    source: String(item?.source || 'News').trim(),
    publishedAt: Number(item?.publishedAt) || 0,
    link: String(item?.link || ''),
  };
}

// Market headlines for a trading date: stories published that Eastern day first; if the feed has
// none from that day, the newest stories from the 3 days before the end of that day.
export function selectNewsForDate(items, dateKey, { limit = MARKET_NEWS_LIMIT } = {}) {
  const list = (items || []).filter((item) => item && item.title && item.link && Number.isFinite(item.publishedAt));
  const onDay = list
    .filter((item) => etDateKey(item.publishedAt) === dateKey)
    .sort((a, b) => b.publishedAt - a.publishedAt);
  if (onDay.length) return onDay.slice(0, limit);
  const start = etWallTimeToMs(addDaysKey(dateKey, -3), 0);
  const end = etWallTimeToMs(addDaysKey(dateKey, 1), 0);
  return list
    .filter((item) => item.publishedAt >= start && item.publishedAt < end)
    .sort((a, b) => b.publishedAt - a.publishedAt)
    .slice(0, Math.min(limit, 4));
}

// News for one personal stock. For a daily issue only stories up to the end of that day count;
// stories from that day come first, then one recent story from the 14 days before it.
export function selectPersonalNews(items, { dateKey = null, now = Date.now() } = {}, { limit = PERSONAL_NEWS_LIMIT } = {}) {
  const list = (items || []).filter((item) => item && item.title && item.link && Number.isFinite(item.publishedAt));
  if (!dateKey) {
    return list
      .filter((item) => item.publishedAt <= now + 5 * 60 * 1000)
      .sort((a, b) => b.publishedAt - a.publishedAt)
      .slice(0, limit);
  }
  const end = etWallTimeToMs(addDaysKey(dateKey, 1), 0);
  const eligible = list.filter((item) => item.publishedAt < end).sort((a, b) => b.publishedAt - a.publishedAt);
  const onDay = eligible.filter((item) => etDateKey(item.publishedAt) === dateKey);
  if (onDay.length) return onDay.slice(0, limit);
  return eligible.filter((item) => item.publishedAt >= end - 14 * DAY_MS).slice(0, Math.min(limit, 1));
}

export function selectLatestNews(items, { now = Date.now(), limit = MARKET_NEWS_LIMIT } = {}) {
  return (items || [])
    .filter((item) => item && item.title && item.link && Number.isFinite(item.publishedAt))
    .filter((item) => item.publishedAt <= now + 5 * 60 * 1000)
    .sort((a, b) => b.publishedAt - a.publishedAt)
    .slice(0, limit);
}

function indexClause(index, live) {
  if (!index || !Number.isFinite(index.changePercent) || !Number.isFinite(index.value)) return null;
  const pct = Math.abs(index.changePercent).toFixed(2);
  const value = fmtIndexValue(index.value);
  const name = `the ${index.label}`;
  if (live) {
    if (index.changePercent > 0) return `${name} was up ${pct}% at ${value}`;
    if (index.changePercent < 0) return `${name} was down ${pct}% at ${value}`;
    return `${name} was flat at ${value}`;
  }
  if (index.changePercent > 0) return `${name} rose ${pct}% to ${value}`;
  if (index.changePercent < 0) return `${name} fell ${pct}% to ${value}`;
  return `${name} held steady at ${value}`;
}

/**
 * Plain-English market summary built only from the numbers passed in. Missing parts are named.
 */
export function buildMarketSummary({
  indices = [],
  sectors = [],
  gainers = [],
  losers = [],
  scan = null,
  dateLabel = '',
  timeLabel = null,
  live = false,
  moverMinPercent = MOVER_MIN_PERCENT,
}) {
  const parts = [];
  const clauses = indices.map((index) => indexClause(index, live)).filter(Boolean);
  if (clauses.length) {
    const lead = live && timeLabel ? `As of ${timeLabel} on ${dateLabel}, ` : `On ${dateLabel}, `;
    parts.push(`${lead}${joinClauses(clauses)}.`);
  } else {
    parts.push(`Index data was not available for ${live ? 'this update' : dateLabel}.`);
  }

  const withSectors = sectors.filter((sector) => Number.isFinite(sector?.changePercent));
  if (withSectors.length >= 2) {
    const up = withSectors.filter((sector) => sector.changePercent > 0).length;
    const down = withSectors.filter((sector) => sector.changePercent < 0).length;
    const flat = withSectors.length - up - down;
    const total =
      withSectors.length === SECTOR_ETFS.length
        ? `${withSectors.length} sector funds`
        : `${withSectors.length} sector funds with data`;
    const counts = flat > 0 ? `${up} rose, ${down} fell and ${flat} were flat` : `${up} rose and ${down} fell`;
    const sorted = [...withSectors].sort((a, b) => b.changePercent - a.changePercent);
    const best = sorted[0];
    const worst = sorted[sorted.length - 1];
    let sentence = `Of the ${total}, ${counts}.`;
    if (best.changePercent !== worst.changePercent) {
      sentence += ` ${best.label} was the strongest at ${fmtPct(best.changePercent)} and ${worst.label} was the weakest at ${fmtPct(worst.changePercent)}.`;
    } else {
      sentence += ` All of them moved ${fmtPct(best.changePercent)}.`;
    }
    parts.push(sentence);
  } else if (withSectors.length === 1) {
    parts.push(`Only one sector fund had data: ${withSectors[0].label} at ${fmtPct(withSectors[0].changePercent)}.`);
  } else {
    parts.push('Sector data was not available for this session.');
  }

  if (scan && scan.scanned > 0) {
    parts.push(`In our ${scan.scanned}-stock scan, ${scan.advancers} stocks rose and ${scan.decliners} fell.`);
    const moves = [];
    if (gainers.length) moves.push(`the biggest gainer was ${moverLabel(gainers[0])} at ${fmtPct(gainers[0].changePercent)}`);
    if (losers.length) moves.push(`the biggest loser was ${moverLabel(losers[0])} at ${fmtPct(losers[0].changePercent)}`);
    if (moves.length) parts.push(`Among the notable moves, ${joinClauses(moves)}.`);
    else parts.push(`No stock in the scan moved ${moverMinPercent}% or more.`);
  } else {
    parts.push('Mover data was not available for this session.');
  }

  return parts.join(' ');
}

export function collectPersonalSymbols({ watchlists = [], portfolio = [] } = {}, { limit = MAX_PERSONAL_SYMBOLS } = {}) {
  const portfolioSymbols = [];
  const watchlistSymbols = [];
  const sourcesBySymbol = new Map();
  const addSource = (symbol, source) => {
    const clean = String(symbol || '').trim().toUpperCase();
    if (!clean) return;
    if (!sourcesBySymbol.has(clean)) sourcesBySymbol.set(clean, []);
    const list = sourcesBySymbol.get(clean);
    if (!list.includes(source)) list.push(source);
  };
  for (const holding of portfolio || []) {
    const symbol = String(holding?.symbol || '').trim().toUpperCase();
    if (!symbol) continue;
    if (!portfolioSymbols.includes(symbol)) portfolioSymbols.push(symbol);
    addSource(symbol, 'portfolio');
  }
  for (const list of watchlists || []) {
    for (const raw of list?.symbols || []) {
      const symbol = String(raw || '').trim().toUpperCase();
      if (!symbol) continue;
      if (!watchlistSymbols.includes(symbol)) watchlistSymbols.push(symbol);
      addSource(symbol, 'watchlist');
    }
  }
  const all = [...portfolioSymbols, ...watchlistSymbols.filter((symbol) => !portfolioSymbols.includes(symbol))];
  const symbols = all.slice(0, limit);
  const orderedSources = new Map();
  for (const symbol of symbols) {
    const sources = sourcesBySymbol.get(symbol) || [];
    orderedSources.set(symbol, ['portfolio', 'watchlist'].filter((source) => sources.includes(source)));
  }
  return {
    symbols,
    sourcesBySymbol: orderedSources,
    totalFound: all.length,
    portfolioCount: portfolioSymbols.length,
    watchlistCount: watchlistSymbols.length,
    truncated: all.length > symbols.length,
  };
}

function composeIssue({ kind, dateKey, createdAt, market, personal, asOfLabel }) {
  const dateLabel = formatDateLabel(dateKey);
  const id = kind === 'daily' ? `daily-${dateKey}` : `extra-${dateKey}-${createdAt}`;
  const defaultAsOf =
    kind === 'daily'
      ? `At the close on ${dateLabel}`
      : `Latest prices as of ${formatEtTimeLabel(createdAt)} on ${dateLabel}`;
  return {
    id,
    kind,
    date: dateKey,
    dateLabel,
    createdAt,
    title: kind === 'daily' ? 'Market Pulse Daily' : 'Market Pulse Extra',
    asOfLabel: asOfLabel || defaultAsOf,
    market,
    personal,
    disclaimer: NEWSLETTER_DISCLAIMER,
  };
}

/**
 * Streamer mode hides holdings across the app. Apply the same rule to saved issues so a
 * portfolio-only stock never appears on screen while streamer mode is on.
 */
export function redactIssueForStreamer(issue, streamerOn) {
  if (!issue || !issue.personal || issue.personal.scope !== 'personal') return issue;
  if (!streamerOn) return issue;
  const kept = [];
  for (const item of issue.personal.symbols || []) {
    const sources = (item.sources || []).filter((source) => source !== 'portfolio');
    if (!sources.length) continue;
    kept.push(sources.length === (item.sources || []).length ? item : { ...item, sources });
  }
  const personal = { ...issue.personal, symbols: kept, portfolioCount: 0 };
  if (!kept.length) {
    personal.scope = 'general';
    personal.note =
      'Streamer mode is on, so your portfolio stocks are hidden from this issue. Your watchlist has no other stocks, so this is the general market issue.';
  }
  return { ...issue, personal };
}

// ---------------------------------------------------------------------------
// Storage in DATA_DIR
// ---------------------------------------------------------------------------

function newsletterRoot() {
  return path.join(getDataDir(), 'newsletters');
}

function dailyFile(dateKey) {
  return path.join(newsletterRoot(), 'daily', `${dateKey}.json`);
}

function safeUserId(userId) {
  const raw = String(userId || '');
  if (/^[A-Za-z0-9_-]{1,80}$/.test(raw)) return raw;
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function userFile(userId) {
  return path.join(newsletterRoot(), 'users', `${safeUserId(userId)}.json`);
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err?.code !== 'ENOENT') console.warn(`[newsletters] Could not read ${file}: ${err.message}`);
    return null;
  }
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }
}

function readUserNewsletters(userId) {
  const doc = readJsonFile(userFile(userId));
  if (!doc || typeof doc !== 'object') return { version: 1, extraDate: null, issues: [] };
  return {
    version: 1,
    extraDate: typeof doc.extraDate === 'string' ? doc.extraDate : null,
    issues: Array.isArray(doc.issues)
      ? doc.issues.filter((issue) => issue && typeof issue.id === 'string' && issue.market)
      : [],
  };
}

function writeUserNewsletters(userId, doc) {
  const next = {
    version: 1,
    extraDate: typeof doc.extraDate === 'string' ? doc.extraDate : null,
    issues: [...(doc.issues || [])].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_ISSUES_PER_USER),
  };
  writeJsonFile(userFile(userId), next);
  return next;
}

const inflight = new Map();

function singleFlight(key, worker) {
  if (inflight.has(key)) return inflight.get(key);
  const promise = Promise.resolve()
    .then(worker)
    .finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

const extraInFlight = new Set();
const resolvedDates = new Map();

// ---------------------------------------------------------------------------
// General daily market issue
// ---------------------------------------------------------------------------

function indexRow(spec, move) {
  return {
    symbol: spec.symbol,
    label: spec.label,
    value: move.close,
    previousClose: move.previousClose,
    change: round2(move.change),
    changePercent: round2(move.changePercent),
  };
}

function sectorRow(spec, move) {
  return {
    symbol: spec.symbol,
    label: spec.label,
    value: move.close,
    changePercent: round2(move.changePercent),
  };
}

function roundOrNull(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function indexRowFromQuote(spec, quote) {
  return {
    symbol: spec.symbol,
    label: spec.label,
    value: quote.price,
    previousClose: roundOrNull(quote.previousClose),
    change: roundOrNull(quote.change),
    changePercent: roundOrNull(quote.changePercent),
  };
}

function sectorRowFromQuote(spec, quote) {
  return {
    symbol: spec.symbol,
    label: spec.label,
    value: quote.price,
    changePercent: roundOrNull(quote.changePercent),
  };
}

async function buildDailyGeneral(candidateDate, { now = Date.now() } = {}) {
  const indexBars = await loadBarsForSymbols(MARKET_INDICES.map((item) => item.symbol));

  // Pick the newest date up to the candidate where the index data really traded. This steps
  // back over an exchange holiday that is missing from the calendar list.
  let dateKey = candidateDate;
  const candidateDates = new Set();
  for (const entry of indexBars.values()) {
    for (const bar of entry.bars) {
      if (bar.date <= candidateDate) candidateDates.add(bar.date);
    }
  }
  const sortedDates = [...candidateDates].sort().reverse();
  for (const date of sortedDates) {
    let count = 0;
    for (const spec of MARKET_INDICES) {
      const entry = indexBars.get(spec.symbol);
      if (entry && barMoveOnDate(entry.bars, date)) count += 1;
    }
    if (count >= 2) {
      dateKey = date;
      break;
    }
  }

  const dateLabel = formatDateLabel(dateKey);
  const missing = [];
  const sources = new Set();

  const indices = [];
  for (const spec of MARKET_INDICES) {
    const entry = indexBars.get(spec.symbol);
    const move = entry ? barMoveOnDate(entry.bars, dateKey) : null;
    if (move) {
      indices.push(indexRow(spec, move));
      sources.add(entry.source);
    } else {
      missing.push(`${spec.label} index data was not available for this date.`);
    }
  }

  const sectorBars = await loadBarsForSymbols(SECTOR_ETFS.map((item) => item.symbol));
  const sectors = [];
  let sectorsWithoutData = 0;
  for (const spec of SECTOR_ETFS) {
    const entry = sectorBars.get(spec.symbol);
    const move = entry ? barMoveOnDate(entry.bars, dateKey) : null;
    if (move) {
      sectors.push(sectorRow(spec, move));
      sources.add(entry.source);
    } else {
      sectorsWithoutData += 1;
    }
  }
  sectors.sort((a, b) => b.changePercent - a.changePercent || a.symbol.localeCompare(b.symbol));
  if (sectorsWithoutData === SECTOR_ETFS.length) missing.push('Sector fund data was not available for this date.');
  else if (sectorsWithoutData > 0) {
    missing.push(`${sectorsWithoutData} of ${SECTOR_ETFS.length} sector funds had no data for this date.`);
  }

  const [moverBars, moverQuotes] = await Promise.all([
    loadBarsForSymbols(MOVERS_UNIVERSE),
    getCnbcIdeaQuotes(MOVERS_UNIVERSE).catch(() => new Map()),
  ]);
  const moverRows = [];
  for (const symbol of MOVERS_UNIVERSE) {
    const entry = moverBars.get(symbol);
    const move = entry ? barMoveOnDate(entry.bars, dateKey) : null;
    if (!move) continue;
    const quote = moverQuotes.get(symbol);
    sources.add(entry.source);
    if (quote) sources.add('CNBC');
    moverRows.push({
      symbol,
      name: quote?.name || symbol,
      price: move.close,
      changePercent: round2(move.changePercent),
    });
  }
  const { gainers, losers, scan } = buildMovers(moverRows);
  if (scan.scanned === 0) missing.push('Mover data was not available for this date.');

  let news = [];
  try {
    const feed = await getMarketNews();
    news = selectNewsForDate(feed, dateKey).map(toNewsItem);
    for (const item of news) if (item.source) sources.add(item.source);
    if (!news.length) missing.push('No market news was found for this date.');
  } catch (err) {
    console.warn(`[newsletters] Market news failed for ${dateKey}: ${err.message}`);
    missing.push('Market news was not available when this issue was written.');
  }

  if (!indices.length && !sectors.length && moverRows.length === 0) {
    const err = new Error('Market data is unavailable right now. Try again in a moment.');
    err.status = 502;
    throw err;
  }

  const scanSummary = {
    scanned: scan.scanned,
    universeSize: MOVERS_UNIVERSE.length,
    advancers: scan.advancers,
    decliners: scan.decliners,
  };
  const summary = buildMarketSummary({ indices, sectors, gainers, losers, scan: scanSummary, dateLabel });
  const market = {
    date: dateKey,
    dateLabel,
    mode: 'daily',
    summary,
    indices,
    sectors,
    gainers,
    losers,
    moverMinPercent: MOVER_MIN_PERCENT,
    scan: scanSummary,
    news,
    notes: [...MARKET_NOTES],
    missing,
    sources: [...sources],
  };
  return { date: dateKey, dateLabel, createdAt: now, market };
}

async function getGeneralDaily(candidateDate, { now = Date.now() } = {}) {
  const mapped = resolvedDates.get(candidateDate) || candidateDate;
  const existing = readJsonFile(dailyFile(mapped));
  if (existing && existing.market && existing.date === mapped) {
    resolvedDates.set(candidateDate, existing.date);
    return existing;
  }
  return singleFlight(`general:${candidateDate}`, async () => {
    const again = readJsonFile(dailyFile(mapped));
    if (again && again.market && again.date === mapped) return again;
    const built = await buildDailyGeneral(candidateDate, { now });
    writeJsonFile(dailyFile(built.date), built);
    resolvedDates.set(candidateDate, built.date);
    return built;
  });
}

// ---------------------------------------------------------------------------
// Personal and extra issues
// ---------------------------------------------------------------------------

async function loadPersonalNews(symbols, { dateKey = null, now = Date.now() } = {}) {
  const map = new Map();
  await mapWithConcurrency(symbols, NEWS_CONCURRENCY, async (symbol) => {
    try {
      const feed = await getPerStockNews(symbol);
      const picked = selectPersonalNews(feed, { dateKey, now }).map(toNewsItem);
      if (picked.length) map.set(symbol, picked);
    } catch {
      // No news for this ticker right now. The issue says so per stock.
    }
  });
  return map;
}

function personalBase(collected, stateUser, streamer) {
  const hasPortfolio = Array.isArray(stateUser?.portfolio) && stateUser.portfolio.length > 0;
  let note = null;
  if (!collected.symbols.length) {
    note =
      streamer && hasPortfolio
        ? 'Streamer mode is on, so your portfolio stocks are hidden from this issue. Your watchlist is empty, so this is the general market issue.'
        : 'Your portfolio and watchlist are empty, so this is the general market issue.';
  }
  return {
    scope: 'general',
    symbols: [],
    portfolioCount: collected.portfolioCount,
    watchlistCount: collected.watchlistCount,
    totalFound: collected.totalFound,
    note,
  };
}

async function buildUserDailyIssue(userId, dateKey, general, { now = Date.now() } = {}) {
  const stateUser = getState(userId);
  const streamer = getUserSettings(userId).streamerMode === true;
  const portfolio = streamer ? [] : stateUser.portfolio || [];
  const collected = collectPersonalSymbols({ watchlists: stateUser.watchlists || [], portfolio });
  const personal = personalBase(collected, stateUser, streamer);
  if (!collected.symbols.length) {
    return composeIssue({ kind: 'daily', dateKey, createdAt: now, market: general.market, personal });
  }

  const symbols = collected.symbols;
  const [bars, quotes, newsMap] = await Promise.all([
    loadBarsForSymbols(symbols),
    getCnbcIdeaQuotes(symbols).catch(() => new Map()),
    loadPersonalNews(symbols, { dateKey, now }),
  ]);
  const items = symbols.map((symbol) => {
    const entry = bars.get(symbol);
    const move = entry ? barMoveOnDate(entry.bars, dateKey) : null;
    const quote = quotes.get(symbol);
    return {
      symbol,
      name: quote?.name || symbol,
      sources: collected.sourcesBySymbol.get(symbol) || ['watchlist'],
      price: move ? move.close : null,
      previousClose: move ? move.previousClose : null,
      changePercent: move ? round2(move.changePercent) : null,
      currency: quote?.currency || 'USD',
      source: move ? entry.source : null,
      note: move ? null : 'Price data was not available for this stock on this date.',
      news: newsMap.get(symbol) || [],
    };
  });
  personal.scope = 'personal';
  personal.symbols = items;
  if (collected.truncated) {
    personal.note = `Showing your first ${symbols.length} of ${collected.totalFound} tickers (portfolio first, then watchlist).`;
  }
  return composeIssue({ kind: 'daily', dateKey, createdAt: now, market: general.market, personal });
}

export async function ensureDailyIssueForUser(userId, { now = Date.now() } = {}) {
  const candidate = latestCompletedTradingDate(now);
  const general = await getGeneralDaily(candidate, { now });
  const dateKey = general.date;
  const dailyId = `daily-${dateKey}`;
  const doc = readUserNewsletters(userId);
  const existing = doc.issues.find((issue) => issue.id === dailyId);
  if (existing) return { issue: existing, general, dateKey };

  return singleFlight(`user:${userId}:${dateKey}`, async () => {
    const fresh = readUserNewsletters(userId);
    const again = fresh.issues.find((issue) => issue.id === dailyId);
    if (again) return { issue: again, general, dateKey };
    const issue = await buildUserDailyIssue(userId, dateKey, general, { now });
    fresh.issues = fresh.issues.filter((item) => item.id !== issue.id);
    fresh.issues.unshift(issue);
    writeUserNewsletters(userId, fresh);
    return { issue, general, dateKey };
  });
}

function liveMarketFromQuotes(quotes, { now = Date.now() } = {}) {
  const dateKey = etDateKey(now);
  const dateLabel = formatDateLabel(dateKey);
  const timeLabel = formatEtTimeLabel(now);
  const missing = [];
  const sources = new Set();
  const indices = [];
  for (const spec of MARKET_INDICES) {
    const quote = quotes.get(spec.symbol);
    if (quote && Number.isFinite(quote.price) && Number.isFinite(quote.changePercent)) {
      indices.push(indexRowFromQuote(spec, quote));
      sources.add('CNBC');
    } else {
      missing.push(`${spec.label} index data was not available right now.`);
    }
  }
  const sectors = [];
  let sectorsWithoutData = 0;
  for (const spec of SECTOR_ETFS) {
    const quote = quotes.get(spec.symbol);
    if (quote && Number.isFinite(quote.price) && Number.isFinite(quote.changePercent)) {
      sectors.push(sectorRowFromQuote(spec, quote));
      sources.add('CNBC');
    } else {
      sectorsWithoutData += 1;
    }
  }
  sectors.sort((a, b) => b.changePercent - a.changePercent || a.symbol.localeCompare(b.symbol));
  if (sectorsWithoutData === SECTOR_ETFS.length) missing.push('Sector fund data was not available right now.');
  else if (sectorsWithoutData > 0) {
    missing.push(`${sectorsWithoutData} of ${SECTOR_ETFS.length} sector funds had no data right now.`);
  }

  const rows = [];
  for (const symbol of MOVERS_UNIVERSE) {
    const quote = quotes.get(symbol);
    if (quote && Number.isFinite(quote.price) && Number.isFinite(quote.changePercent)) {
      rows.push({ symbol, name: quote.name || symbol, price: quote.price, changePercent: round2(quote.changePercent) });
      sources.add('CNBC');
    }
  }
  const { gainers, losers, scan } = buildMovers(rows);
  if (scan.scanned === 0) missing.push('Mover data was not available right now.');
  const scanSummary = {
    scanned: scan.scanned,
    universeSize: MOVERS_UNIVERSE.length,
    advancers: scan.advancers,
    decliners: scan.decliners,
  };
  const summary = buildMarketSummary({ indices, sectors, gainers, losers, scan: scanSummary, dateLabel, timeLabel, live: true });
  return {
    dateKey,
    dateLabel,
    timeLabel,
    indices,
    sectors,
    gainers,
    losers,
    scan: scanSummary,
    summary,
    missing,
    sources,
  };
}

async function buildExtraIssue(userId, { now = Date.now() } = {}) {
  const dateKey = etDateKey(now);
  const stateUser = getState(userId);
  const streamer = getUserSettings(userId).streamerMode === true;
  const portfolio = streamer ? [] : stateUser.portfolio || [];
  const collected = collectPersonalSymbols({ watchlists: stateUser.watchlists || [], portfolio });
  const personalSymbols = collected.symbols;
  const personal = personalBase(collected, stateUser, streamer);

  const marketSymbols = Array.from(
    new Set([
      ...MARKET_INDICES.map((item) => item.symbol),
      ...SECTOR_ETFS.map((item) => item.symbol),
      ...MOVERS_UNIVERSE,
      ...personalSymbols,
    ])
  );
  let quotes = null;
  try {
    quotes = await getCnbcIdeaQuotes(marketSymbols);
  } catch (err) {
    console.warn(`[newsletters] Live quotes failed for the extra issue: ${err.message}`);
  }

  if (!quotes || quotes.size === 0) {
    // Live prices are down. Use the latest close data so the reader still gets a real issue.
    const { issue: daily } = await ensureDailyIssueForUser(userId, { now });
    return composeIssue({
      kind: 'extra',
      dateKey,
      createdAt: now,
      market: {
        ...daily.market,
        mode: 'extra',
        notes: [...(daily.market.notes || []), 'Live prices were not available, so this issue uses the latest close data.'],
      },
      personal: daily.personal,
      asOfLabel: `At the close on ${daily.dateLabel}`,
    });
  }

  const live = liveMarketFromQuotes(quotes, { now });
  if (!live.indices.length && !live.sectors.length && !live.gainers.length && !live.losers.length && live.scan.scanned === 0) {
    const err = new Error('Market data is unavailable right now. Try again in a moment.');
    err.status = 502;
    throw err;
  }
  const sources = new Set(live.sources);
  let news = [];
  const missing = [...live.missing];
  try {
    const feed = await getMarketNews();
    news = selectLatestNews(feed, { now, limit: MARKET_NEWS_LIMIT }).map(toNewsItem);
    for (const item of news) if (item.source) sources.add(item.source);
    if (!news.length) missing.push('No market news was found right now.');
  } catch (err) {
    console.warn(`[newsletters] Market news failed for the extra issue: ${err.message}`);
    missing.push('Market news was not available right now.');
  }

  const market = {
    date: live.dateKey,
    dateLabel: live.dateLabel,
    mode: 'extra',
    summary: live.summary,
    indices: live.indices,
    sectors: live.sectors,
    gainers: live.gainers,
    losers: live.losers,
    moverMinPercent: MOVER_MIN_PERCENT,
    scan: live.scan,
    news,
    notes: [...MARKET_NOTES, `Prices are live as of ${live.timeLabel} and can change until the market closes.`],
    missing,
    sources: [...sources],
  };

  if (personalSymbols.length) {
    const newsMap = await loadPersonalNews(personalSymbols, { dateKey: null, now });
    personal.scope = 'personal';
    personal.symbols = personalSymbols.map((symbol) => {
      const quote = quotes.get(symbol);
      const hasQuote = quote && Number.isFinite(quote.price) && Number.isFinite(quote.changePercent);
      if (hasQuote) sources.add('CNBC');
      return {
        symbol,
        name: quote?.name || symbol,
        sources: collected.sourcesBySymbol.get(symbol) || ['watchlist'],
        price: hasQuote ? quote.price : null,
        previousClose: hasQuote ? roundOrNull(quote.previousClose) : null,
        changePercent: hasQuote ? round2(quote.changePercent) : null,
        currency: quote?.currency || 'USD',
        source: hasQuote ? 'CNBC' : null,
        note: hasQuote ? null : 'Live price data was not available for this stock right now.',
        news: newsMap.get(symbol) || [],
      };
    });
    if (collected.truncated) {
      personal.note = `Showing your first ${personalSymbols.length} of ${collected.totalFound} tickers (portfolio first, then watchlist).`;
    }
  }

  market.sources = [...sources];
  return composeIssue({ kind: 'extra', dateKey, createdAt: now, market, personal });
}

function extraState(doc, now) {
  const todayKey = etDateKey(now);
  const usedToday = doc.extraDate === todayKey;
  const availableAt = nextEtMidnight(now);
  const created = usedToday
    ? doc.issues.find((issue) => issue.kind === 'extra' && etDateKey(issue.createdAt) === todayKey)
    : null;
  return {
    usedToday,
    todayDate: todayKey,
    availableAt,
    availableLabel: formatEtDayTimeLabel(availableAt),
    createdIssueId: created?.id || null,
    createdAt: created?.createdAt || null,
    createdLabel: created ? formatEtTimeLabel(created.createdAt) : null,
  };
}

export async function createExtraIssue(userId, { now = Date.now() } = {}) {
  const todayKey = etDateKey(now);
  const doc = readUserNewsletters(userId);
  if (doc.extraDate === todayKey) {
    const availableAt = nextEtMidnight(now);
    const err = new Error(
      `Your extra newsletter is used for today. You can make another one on ${formatEtDayTimeLabel(availableAt)}.`
    );
    err.status = 409;
    err.code = 'EXTRA_USED';
    throw err;
  }
  if (extraInFlight.has(userId)) {
    const err = new Error('Your extra newsletter is being written right now. Check again in a moment.');
    err.status = 409;
    err.code = 'EXTRA_PENDING';
    throw err;
  }
  extraInFlight.add(userId);
  try {
    const issue = await buildExtraIssue(userId, { now });
    const fresh = readUserNewsletters(userId);
    if (fresh.extraDate === todayKey) {
      const err = new Error('Your extra newsletter is used for today.');
      err.status = 409;
      err.code = 'EXTRA_USED';
      throw err;
    }
    fresh.extraDate = todayKey;
    fresh.issues = fresh.issues.filter((item) => item.id !== issue.id);
    fresh.issues.unshift(issue);
    writeUserNewsletters(userId, fresh);
    return issue;
  } finally {
    extraInFlight.delete(userId);
  }
}

function issueSummary(issue) {
  return {
    id: issue.id,
    kind: issue.kind,
    date: issue.date,
    dateLabel: issue.dateLabel,
    title: issue.title,
    createdAt: issue.createdAt,
    scope: issue.personal?.scope || 'general',
    symbolCount: issue.personal?.symbols?.length || 0,
  };
}

export async function getNewsletterState(userId, { now = Date.now() } = {}) {
  const { issue: dailyIssue } = await ensureDailyIssueForUser(userId, { now });
  const doc = readUserNewsletters(userId);
  const streamer = getUserSettings(userId).streamerMode === true;
  const merged = doc.issues.some((issue) => issue.id === dailyIssue.id) ? doc.issues : [dailyIssue, ...doc.issues];
  const issues = merged
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((issue) => redactIssueForStreamer(issue, streamer));
  const newest = issues[0] || null;
  const latestDaily = issues.find((issue) => issue.id === dailyIssue.id) || redactIssueForStreamer(dailyIssue, streamer);
  const todayKey = etDateKey(now);
  return {
    todayDate: todayKey,
    latestDailyId: dailyIssue.id,
    dailyDate: dailyIssue.date,
    dailyIsToday: dailyIssue.date === todayKey,
    newestIssueId: newest?.id || null,
    latest: newest,
    latestDaily,
    issues: issues.map(issueSummary),
    extra: extraState(doc, now),
    email: { enabled: false, note: EMAIL_NOTE },
    refreshMs: NEWSLETTER_REFRESH_MS,
    serverTime: now,
  };
}

export async function getNewsletterIssue(userId, issueId, { now = Date.now() } = {}) {
  const id = typeof issueId === 'string' ? issueId.trim() : '';
  if (!id) {
    const err = new Error('Issue not found.');
    err.status = 404;
    throw err;
  }
  const doc = readUserNewsletters(userId);
  let issue = doc.issues.find((item) => item.id === id) || null;
  if (!issue && /^daily-\d{4}-\d{2}-\d{2}$/.test(id)) {
    const { issue: daily } = await ensureDailyIssueForUser(userId, { now });
    if (daily.id === id) issue = daily;
  }
  if (!issue) {
    const err = new Error('Issue not found.');
    err.status = 404;
    throw err;
  }
  return redactIssueForStreamer(issue, getUserSettings(userId).streamerMode === true);
}

// ---------------------------------------------------------------------------
// Daily scheduler: writes the general issue after the close, then one issue per user.
// ---------------------------------------------------------------------------

let schedulerTimer = null;
let schedulerStartTimer = null;
let schedulerRunning = false;

export async function runNewsletterScheduler({ now = Date.now() } = {}) {
  if (schedulerRunning) return { skipped: true };
  schedulerRunning = true;
  try {
    const candidate = latestCompletedTradingDate(now);
    const general = await getGeneralDaily(candidate, { now });
    const dateKey = general.date;
    let usersUpdated = 0;
    for (const user of listUsers()) {
      try {
        const doc = readUserNewsletters(user.id);
        if (doc.issues.some((issue) => issue.id === `daily-${dateKey}`)) continue;
        await ensureDailyIssueForUser(user.id, { now });
        usersUpdated += 1;
      } catch (err) {
        console.warn(`[newsletters] Could not write the issue for ${user.id}: ${err.message}`);
      }
    }
    return { skipped: false, date: dateKey, usersUpdated };
  } finally {
    schedulerRunning = false;
  }
}

export function startNewsletterScheduler({ intervalMs = NEWSLETTER_SCHEDULER_MS } = {}) {
  if (schedulerTimer) return;
  const run = (label) => {
    runNewsletterScheduler()
      .then((result) => {
        if (!result.skipped) {
          console.log(`[newsletters] Issue for ${result.date} is ready (${result.usersUpdated} new user issues).`);
        }
      })
      .catch((err) => console.warn(`[newsletters] ${label} failed: ${err.message}`));
  };
  schedulerTimer = setInterval(() => run('Scheduled check'), intervalMs);
  schedulerTimer.unref?.();
  schedulerStartTimer = setTimeout(() => run('Startup check'), 5000);
  schedulerStartTimer.unref?.();
}

export function stopNewsletterScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  if (schedulerStartTimer) clearTimeout(schedulerStartTimer);
  schedulerTimer = null;
  schedulerStartTimer = null;
}
