import crypto from 'node:crypto';
import { normalizeSymbol } from './yahoo.js';
import { parseNumberToken, todayDateString } from './portfolioParser.js';

export const MAX_HOLDINGS = 200;
export const MAX_IMPORT_ROWS = 50;
export const MAX_NOTE_LENGTH = 200;
export const MAX_BROKER_LENGTH = 80;
export const MAX_QUANTITY = 1e12;
export const MAX_PRICE = 1e9;
export const PORTFOLIO_SCREENSHOT_MAX_BYTES = 10 * 1024 * 1024;
export const PORTFOLIO_REFRESH_MS = 5000;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function roundQuantity(value) {
  return Math.round(value * 1e8) / 1e8;
}

export function isValidDateString(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validateBuyDate(raw, now = Date.now()) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw httpError(400, 'Enter a buy date (YYYY-MM-DD).');
  }
  const value = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !isValidDateString(value)) {
    throw httpError(400, 'Enter a valid buy date (YYYY-MM-DD).');
  }
  if (value > todayDateString(now)) {
    throw httpError(400, 'Buy date cannot be in the future.');
  }
  return value;
}

function cleanOptionalText(value, field, maxLength, label) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw httpError(400, `${label} must be text.`);
  const text = value.trim();
  if (text.length > maxLength) throw httpError(400, `${label} must be ${maxLength} characters or less.`);
  return text;
}

/**
 * Validates a holding from an add, edit, or import request.
 * mode "amount" turns the total amount invested into quantity = amount / buy price.
 * With existing, missing fields keep their current values (partial edit).
 */
export function parseHoldingFields(input, { existing = null, now = Date.now() } = {}) {
  const body = input && typeof input === 'object' ? input : {};
  const rawSymbol = body.symbol !== undefined ? body.symbol : existing?.symbol;
  const symbol = normalizeSymbol(typeof rawSymbol === 'string' ? rawSymbol : '');
  if (!symbol) throw httpError(400, 'Enter a valid ticker symbol, like AAPL, SPY, or BTC-USD.');

  const rawPrice = body.buyPrice !== undefined ? body.buyPrice : existing?.buyPrice;
  if (rawPrice === undefined || rawPrice === null || (typeof rawPrice === 'string' && !rawPrice.trim())) {
    throw httpError(400, 'Enter a buy price per share greater than 0.');
  }
  const buyPrice = parseNumberToken(rawPrice);
  if (buyPrice === null || !(buyPrice > 0)) throw httpError(400, 'Enter a buy price per share greater than 0.');
  if (buyPrice > MAX_PRICE) throw httpError(400, 'That buy price is too large.');

  const rawDate = body.buyDate !== undefined ? body.buyDate : existing?.buyDate;
  const buyDate = validateBuyDate(rawDate, now);

  const mode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : '';
  const hasQuantity = body.quantity !== undefined && body.quantity !== null && String(body.quantity).trim() !== '';
  const hasAmount = body.amount !== undefined && body.amount !== null && String(body.amount).trim() !== '';
  const useAmount = mode === 'amount' || (!hasQuantity && hasAmount);

  let quantity;
  if (useAmount) {
    if (!hasAmount) throw httpError(400, 'Enter the amount you invested, greater than 0.');
    const amount = parseNumberToken(body.amount);
    if (amount === null || !(amount > 0)) throw httpError(400, 'Enter the amount you invested, greater than 0.');
    quantity = roundQuantity(amount / buyPrice);
    if (!(quantity > 0)) throw httpError(400, 'That amount is too small for this buy price.');
  } else {
    const rawQuantity = hasQuantity ? body.quantity : existing?.quantity;
    if (rawQuantity === undefined || rawQuantity === null || String(rawQuantity).trim() === '') {
      throw httpError(400, 'Enter a quantity greater than 0.');
    }
    const parsed = parseNumberToken(rawQuantity);
    if (parsed === null || !(parsed > 0)) throw httpError(400, 'Enter a quantity greater than 0.');
    quantity = roundQuantity(parsed);
  }
  if (!(quantity > 0)) throw httpError(400, 'Enter a quantity greater than 0.');
  if (quantity > MAX_QUANTITY) throw httpError(400, 'That quantity is too large.');

  const rawNote = body.note !== undefined ? body.note : existing?.note;
  const note = cleanOptionalText(rawNote, 'note', MAX_NOTE_LENGTH, 'Note');
  const rawBroker = body.broker !== undefined ? body.broker : existing?.broker;
  const broker = cleanOptionalText(rawBroker, 'broker', MAX_BROKER_LENGTH, 'Broker name');

  return { symbol, quantity, buyPrice, buyDate, note, broker };
}

export function sanitizeStoredHolding(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : crypto.randomUUID();
  const symbol = normalizeSymbol(typeof raw.symbol === 'string' ? raw.symbol : '');
  const quantity =
    typeof raw.quantity === 'number' && Number.isFinite(raw.quantity) && raw.quantity > 0 ? raw.quantity : null;
  const buyPrice = typeof raw.buyPrice === 'number' && Number.isFinite(raw.buyPrice) && raw.buyPrice > 0 ? raw.buyPrice : null;
  const buyDate = typeof raw.buyDate === 'string' && isValidDateString(raw.buyDate) ? raw.buyDate.trim() : null;
  if (!symbol || quantity === null || buyPrice === null || !buyDate) return null;
  const rounded = roundQuantity(quantity) || quantity;
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : now;
  return {
    id,
    symbol,
    quantity: rounded,
    buyPrice,
    buyDate,
    note: typeof raw.note === 'string' ? raw.note.trim().slice(0, MAX_NOTE_LENGTH) : '',
    broker: typeof raw.broker === 'string' ? raw.broker.trim().slice(0, MAX_BROKER_LENGTH) : '',
    createdAt,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt,
  };
}

export function copyHolding(holding) {
  return {
    id: holding.id,
    symbol: holding.symbol,
    quantity: holding.quantity,
    buyPrice: holding.buyPrice,
    buyDate: holding.buyDate,
    note: holding.note || '',
    broker: holding.broker || '',
    createdAt: holding.createdAt,
    updatedAt: holding.updatedAt,
  };
}

/**
 * Groups the portfolio rows of each symbol into one position for the stock page.
 * It uses the same row values as the Portfolio tab, so a position adds up its lots exactly.
 */
export function buildSymbolPositions(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const order = [];
  const bySymbol = new Map();

  for (const row of list) {
    let acc = bySymbol.get(row.symbol);
    if (!acc) {
      acc = {
        symbol: row.symbol,
        name: row.name || row.symbol,
        currency: row.currency || 'USD',
        lots: 0,
        quantity: 0,
        invested: 0,
        pricedLots: 0,
        currentValue: 0,
        todayChange: 0,
        todayBase: 0,
        todayMissing: 0,
        price: null,
        previousClose: null,
        source: null,
      };
      bySymbol.set(row.symbol, acc);
      order.push(row.symbol);
    }
    acc.lots += 1;
    acc.quantity += row.quantity;
    acc.invested += row.quantity * row.buyPrice;
    if (row.priceAvailable) {
      acc.pricedLots += 1;
      acc.currentValue += row.currentValue;
      acc.price = row.price;
      acc.previousClose = row.previousClose;
      acc.source = row.source || null;
      if (row.todayChange !== null && row.previousClose !== null) {
        acc.todayChange += row.todayChange;
        acc.todayBase += row.quantity * row.previousClose;
      } else {
        acc.todayMissing += 1;
      }
    }
  }

  return order.map((symbol) => {
    const acc = bySymbol.get(symbol);
    const quantity = roundQuantity(acc.quantity);
    const avgBuyPrice = acc.quantity > 0 ? acc.invested / acc.quantity : null;
    const priceAvailable = acc.lots > 0 && acc.pricedLots === acc.lots && acc.price !== null;
    if (!priceAvailable) {
      return {
        symbol: acc.symbol,
        name: acc.name,
        lots: acc.lots,
        quantity,
        avgBuyPrice,
        invested: acc.invested,
        priceAvailable: false,
        price: null,
        previousClose: null,
        currency: acc.currency,
        currentValue: null,
        profitLoss: null,
        profitLossPercent: null,
        todayChange: null,
        todayChangePercent: null,
        message: 'No price right now',
        source: null,
      };
    }
    const currentValue = acc.currentValue;
    const profitLoss = currentValue - acc.invested;
    const profitLossPercent = acc.invested > 0 ? (profitLoss / acc.invested) * 100 : null;
    const todayKnown = acc.todayMissing === 0 && acc.todayBase > 0;
    return {
      symbol: acc.symbol,
      name: acc.name,
      lots: acc.lots,
      quantity,
      avgBuyPrice,
      invested: acc.invested,
      priceAvailable: true,
      price: acc.price,
      previousClose: acc.previousClose,
      currency: acc.currency,
      currentValue,
      profitLoss,
      profitLossPercent,
      todayChange: todayKnown ? acc.todayChange : null,
      todayChangePercent: todayKnown ? (acc.todayChange / acc.todayBase) * 100 : null,
      message: null,
      source: acc.source,
    };
  });
}

/**
 * Builds the live portfolio overview from holdings and a Map of quotes (symbol -> quote).
 * Holdings without a live price stay in the list with "No price right now" and are left out of all totals.
 */
export function buildPortfolioOverview(holdings, quotes, { now = Date.now() } = {}) {
  const list = Array.isArray(holdings) ? holdings : [];
  const quoteMap =
    quotes instanceof Map ? quotes : new Map(Object.entries(quotes && typeof quotes === 'object' ? quotes : {}));
  let totalCurrentValue = 0;
  let totalInvested = 0;
  let todayChange = 0;
  let todayBase = 0;
  let todayCounted = 0;
  const missing = [];

  const rows = list.map((holding) => {
    const quote = quoteMap.get(holding.symbol);
    const price =
      quote && typeof quote.price === 'number' && Number.isFinite(quote.price) && quote.price > 0 ? quote.price : null;
    const base = {
      id: holding.id,
      symbol: holding.symbol,
      name: quote?.name || holding.symbol,
      quantity: holding.quantity,
      buyPrice: holding.buyPrice,
      buyDate: holding.buyDate,
      note: holding.note || '',
      broker: holding.broker || '',
      createdAt: holding.createdAt,
      updatedAt: holding.updatedAt,
    };
    if (price === null) {
      missing.push({ id: holding.id, symbol: holding.symbol });
      return {
        ...base,
        priceAvailable: false,
        price: null,
        previousClose: null,
        change: null,
        changePercent: null,
        currency: 'USD',
        currentValue: null,
        invested: null,
        profitLoss: null,
        profitLossPercent: null,
        todayChange: null,
        todayChangePercent: null,
        allocationPercent: null,
        message: 'No price right now',
        source: null,
      };
    }

    const invested = holding.quantity * holding.buyPrice;
    const currentValue = holding.quantity * price;
    const profitLoss = currentValue - invested;
    const profitLossPercent = invested > 0 ? (profitLoss / invested) * 100 : null;
    const previousClose =
      typeof quote.previousClose === 'number' && Number.isFinite(quote.previousClose) && quote.previousClose > 0
        ? quote.previousClose
        : null;
    const change =
      typeof quote.change === 'number' && Number.isFinite(quote.change)
        ? quote.change
        : previousClose !== null
          ? price - previousClose
          : null;
    const changePercent =
      typeof quote.changePercent === 'number' && Number.isFinite(quote.changePercent)
        ? quote.changePercent
        : previousClose !== null
          ? ((price - previousClose) / previousClose) * 100
          : null;
    const rowTodayChange = change !== null ? holding.quantity * change : null;
    const rowTodayBase = previousClose !== null ? holding.quantity * previousClose : null;

    totalCurrentValue += currentValue;
    totalInvested += invested;
    if (rowTodayChange !== null) {
      todayChange += rowTodayChange;
      todayCounted += 1;
    }
    if (rowTodayBase !== null) todayBase += rowTodayBase;

    return {
      ...base,
      priceAvailable: true,
      price,
      previousClose,
      change,
      changePercent,
      currency: 'USD',
      currentValue,
      invested,
      profitLoss,
      profitLossPercent,
      todayChange: rowTodayChange,
      todayChangePercent: changePercent,
      allocationPercent: null,
      message: null,
      source: quote.source || null,
    };
  });

  for (const row of rows) {
    if (row.priceAvailable && totalCurrentValue > 0 && row.currentValue !== null) {
      row.allocationPercent = (row.currentValue / totalCurrentValue) * 100;
    }
  }

  const totalProfitLoss = totalCurrentValue - totalInvested;
  const pricedCount = list.length - missing.length;
  return {
    holdings: rows,
    positions: buildSymbolPositions(rows),
    missing,
    summary: {
      totalCurrentValue,
      totalInvested,
      totalProfitLoss,
      totalProfitLossPercent: totalInvested > 0 ? (totalProfitLoss / totalInvested) * 100 : null,
      todayChange: todayCounted > 0 ? todayChange : 0,
      todayChangePercent: todayBase > 0 ? (todayChange / todayBase) * 100 : null,
      holdingCount: list.length,
      pricedCount,
      excludedCount: missing.length,
      currency: 'USD',
    },
    updatedAt: now,
    refreshMs: PORTFOLIO_REFRESH_MS,
  };
}
