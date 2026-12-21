import crypto from 'node:crypto';
import {
  MAX_WATCHLIST_NAME_LENGTH,
  MAX_WATCHLIST_SYMBOLS,
  MAX_WATCHLISTS,
  getState,
  mutateState,
} from './state.js';

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function copyWatchlist(list) {
  return { id: list.id, name: list.name, symbols: [...list.symbols] };
}

export function publicWatchlists(watchlists) {
  return watchlists.map(copyWatchlist);
}

export function parseWatchlistName(value) {
  if (typeof value !== 'string') throw httpError(400, 'Enter a watchlist name.');
  const name = value.trim();
  if (!name) throw httpError(400, 'Enter a watchlist name.');
  if (name.length > MAX_WATCHLIST_NAME_LENGTH) {
    throw httpError(400, `Watchlist names must be ${MAX_WATCHLIST_NAME_LENGTH} characters or less.`);
  }
  return name;
}

function sameName(a, b) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function resolveWatchlist(watchlists, watchlistId, { fallback = false } = {}) {
  const id = typeof watchlistId === 'string' ? watchlistId.trim() : '';
  if (!id) {
    if (watchlists.length) return watchlists[0];
    throw httpError(404, 'Watchlist not found.');
  }
  const found = watchlists.find((list) => list.id === id);
  if (found) return found;
  if (fallback && watchlists.length) return watchlists[0];
  throw httpError(404, 'Watchlist not found.');
}

export function createWatchlist(userId, rawName) {
  const name = parseWatchlistName(rawName);
  return mutateState(userId, (state) => {
    if (state.watchlists.length >= MAX_WATCHLISTS) {
      throw httpError(400, `You can have up to ${MAX_WATCHLISTS} watchlists. Delete one first.`);
    }
    if (state.watchlists.some((list) => sameName(list.name, name))) {
      throw httpError(409, `You already have a watchlist named "${name}".`);
    }
    const list = { id: crypto.randomUUID(), name, symbols: [] };
    state.watchlists.push(list);
    return { watchlist: copyWatchlist(list), watchlists: publicWatchlists(state.watchlists) };
  });
}

export function renameWatchlist(userId, watchlistId, rawName) {
  const name = parseWatchlistName(rawName);
  return mutateState(userId, (state) => {
    const list = resolveWatchlist(state.watchlists, watchlistId);
    if (state.watchlists.some((item) => item.id !== list.id && sameName(item.name, name))) {
      throw httpError(409, `You already have a watchlist named "${name}".`);
    }
    list.name = name;
    return { watchlist: copyWatchlist(list), watchlists: publicWatchlists(state.watchlists) };
  });
}

export function reorderWatchlists(userId, rawIds) {
  if (!Array.isArray(rawIds) || rawIds.some((id) => typeof id !== 'string')) {
    throw httpError(400, 'Send your watchlist ids in priority order.');
  }
  const ids = rawIds.map((id) => id.trim());
  return mutateState(userId, (state) => {
    const currentIds = state.watchlists.map((list) => list.id);
    const unique = new Set(ids);
    if (
      ids.length !== currentIds.length ||
      unique.size !== ids.length ||
      ids.some((id) => !currentIds.includes(id))
    ) {
      throw httpError(400, 'Send each of your watchlist ids once, in priority order.');
    }
    const byId = new Map(state.watchlists.map((list) => [list.id, list]));
    state.watchlists = ids.map((id) => byId.get(id));
    return { watchlists: publicWatchlists(state.watchlists) };
  });
}

export function deleteWatchlist(userId, watchlistId) {
  return mutateState(userId, (state) => {
    const list = resolveWatchlist(state.watchlists, watchlistId);
    if (state.watchlists.length <= 1) {
      throw httpError(400, 'You need at least one watchlist. Rename it or remove its tickers instead.');
    }
    state.watchlists = state.watchlists.filter((item) => item.id !== list.id);
    // Alerts are tied to the user, not to a watchlist, so they are kept.
    return { deleted: true, id: list.id, watchlists: publicWatchlists(state.watchlists) };
  });
}

export function addWatchlistSymbol(userId, watchlistId, symbol) {
  return mutateState(userId, (state) => {
    const list = resolveWatchlist(state.watchlists, watchlistId);
    if (list.symbols.includes(symbol)) {
      return {
        added: false,
        alreadyExists: true,
        symbols: [...list.symbols],
        watchlist: copyWatchlist(list),
        watchlists: publicWatchlists(state.watchlists),
      };
    }
    if (list.symbols.length >= MAX_WATCHLIST_SYMBOLS) {
      throw httpError(400, `This watchlist is full (${MAX_WATCHLIST_SYMBOLS} symbols). Remove one first.`);
    }
    list.symbols.push(symbol);
    return {
      added: true,
      symbols: [...list.symbols],
      watchlist: copyWatchlist(list),
      watchlists: publicWatchlists(state.watchlists),
    };
  });
}

export function removeWatchlistSymbol(userId, watchlistId, symbol) {
  return mutateState(userId, (state) => {
    const list = resolveWatchlist(state.watchlists, watchlistId);
    const before = list.symbols.length;
    list.symbols = list.symbols.filter((item) => item !== symbol);
    return {
      removed: list.symbols.length !== before,
      symbols: [...list.symbols],
      watchlist: copyWatchlist(list),
      watchlists: publicWatchlists(state.watchlists),
    };
  });
}

export function hasSymbolInAnyWatchlist(state, symbol) {
  return state.watchlists.some((list) => list.symbols.includes(symbol));
}
