// News slots for the My Stocks feed.
// Watchlists are in priority order: the first list is the most important one.
// The top 12 symbol slots get weights of 1/rank (largest remainder rounding), and news from higher lists comes first.

export const NEWS_SYMBOL_BUDGET = 12;
export const NEWS_FEED_LIMIT = 40;
// Safety cap: never take more than 30 symbols from one user in a news request.
export const NEWS_TOTAL_SYMBOL_CAP = 30;

const SPECIAL_NAMES = {
  'BTC-USD': ['BTC', 'Bitcoin'],
  'ETH-USD': ['ETH', 'Ethereum'],
};

// Slots for each list by rank: weight 1/rank, rounded with the largest remainder. Ties go to the higher rank.
export function allocateNewsSlots(listCount, budget = NEWS_SYMBOL_BUDGET) {
  const count = Number.isFinite(listCount) ? Math.floor(listCount) : 0;
  const total = Math.max(0, Math.min(Math.floor(Number(budget) || 0), NEWS_TOTAL_SYMBOL_CAP));
  if (count <= 0 || total === 0) return [];
  const weights = Array.from({ length: count }, (_, index) => 1 / (index + 1));
  const weightSum = weights.reduce((sum, value) => sum + value, 0);
  const exact = weights.map((weight) => (total * weight) / weightSum);
  const slots = exact.map((value) => Math.floor(value));
  let left = total - slots.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let i = 0; i < order.length && left > 0; i += 1) {
    slots[order[i].index] += 1;
    left -= 1;
  }
  for (let i = 0; left > 0; i += 1) {
    slots[i % slots.length] += 1;
    left -= 1;
  }
  return slots;
}

// Chooses up to 12 symbols across all lists, in priority order.
// First pass: each list gets its own slots. Second pass: unused slots go to the next lists in priority order.
export function planWatchlistNews(watchlists, { budget = NEWS_SYMBOL_BUDGET } = {}) {
  const source = Array.isArray(watchlists) ? watchlists : [];
  const total = Math.max(0, Math.min(Math.floor(Number(budget) || 0), NEWS_TOTAL_SYMBOL_CAP));
  const quotas = allocateNewsSlots(source.length, total);
  const taken = new Set();
  const picks = source.map(() => []);
  const lists = source.map((list, index) => ({
    id: list.id,
    name: list.name,
    rank: index + 1,
    symbolCount: Array.isArray(list.symbols) ? list.symbols.length : 0,
  }));

  source.forEach((list, index) => {
    const symbols = Array.isArray(list.symbols) ? list.symbols : [];
    for (const symbol of symbols) {
      if (picks[index].length >= quotas[index]) break;
      if (taken.has(symbol)) continue;
      taken.add(symbol);
      picks[index].push(symbol);
    }
  });

  let left = total - taken.size;
  if (left > 0) {
    for (let index = 0; index < source.length && left > 0; index += 1) {
      const symbols = Array.isArray(source[index].symbols) ? source[index].symbols : [];
      for (const symbol of symbols) {
        if (left <= 0) break;
        if (taken.has(symbol)) continue;
        taken.add(symbol);
        picks[index].push(symbol);
        left -= 1;
      }
    }
  }

  const owners = Object.create(null);
  lists.forEach((list, index) => {
    list.slots = picks[index].length;
    list.symbols = [...picks[index]];
    for (const symbol of picks[index]) {
      owners[symbol] = {
        watchlistId: list.id,
        watchlistName: list.name,
        listRank: list.rank,
      };
    }
  });

  return {
    symbols: picks.flat(),
    lists,
    owners,
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionsSymbol(text, symbol) {
  const tokens = SPECIAL_NAMES[symbol] || [symbol];
  for (const token of tokens) {
    const flags = /^[A-Z0-9]+$/.test(token) ? '' : 'i';
    const pattern = new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(token)}(?![A-Za-z0-9])`, flags);
    if (pattern.test(text)) return true;
  }
  return false;
}

// Adds watchlist fields to each news item, picks the highest-priority symbol it mentions, and orders by priority.
export function applyNewsPriority(items, plan, { multiList = false } = {}) {
  const owned = plan.owners || {};
  const enriched = (Array.isArray(items) ? items : []).map((item) => {
    let matched = null;
    if (multiList) {
      const text = `${item.title || ''} ${item.summary || ''}`;
      for (const symbol of plan.symbols) {
        if (item.ticker === symbol || mentionsSymbol(text, symbol)) {
          matched = symbol;
          break;
        }
      }
      if (!matched && item.ticker && owned[item.ticker]) matched = item.ticker;
    } else if (item.ticker && owned[item.ticker]) {
      matched = item.ticker;
    }
    const owner = matched ? owned[matched] : null;
    return {
      ...item,
      ticker: multiList && matched ? matched : item.ticker,
      watchlistId: owner?.watchlistId ?? null,
      watchlistName: owner?.watchlistName ?? null,
      listRank: owner?.listRank ?? null,
    };
  });

  const totalSlots = plan.symbols.length;
  const ordered = [];
  for (const list of plan.lists) {
    // Share the 40-story feed in the same proportion as the symbol slots, so every list with slots gets stories.
    const cap =
      totalSlots > 0 && list.slots > 0
        ? Math.max(1, Math.floor((NEWS_FEED_LIMIT * list.slots) / totalSlots))
        : 0;
    if (cap === 0) continue;
    const rows = enriched
      .filter((item) => item.listRank === list.rank)
      .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
    ordered.push(...rows.slice(0, cap));
  }
  const rest = enriched
    .filter((item) => !item.listRank)
    .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
  ordered.push(...rest);
  return ordered.slice(0, NEWS_FEED_LIMIT);
}
