import { cached } from './cache.js';
import { getJson, getText } from './http.js';

const FEED_CNBC = {
  url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html',
  source: 'CNBC',
};
const FEED_MARKETWATCH = {
  url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories',
  source: 'MarketWatch',
};

const YAHOO_SEARCH_HOSTS = ['https://query2.finance.yahoo.com', 'https://query1.finance.yahoo.com'];
const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  eacute: 'é',
  egrave: 'è',
  agrave: 'à',
  ccedil: 'ç',
};

function decodeEntities(input) {
  return String(input || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&([a-z]+);/gi, (match, name) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

function cleanText(input) {
  let text = decodeEntities(input);
  text = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  return text.replace(/\s+/g, ' ').trim();
}

function extractTag(block, tag) {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = block.match(regex);
  return match ? match[1] : '';
}

function newsQueryForSymbol(symbol) {
  const special = {
    'BTC-USD': 'Bitcoin',
    'ETH-USD': 'Ethereum',
    '^GSPC': 'S&P 500',
    '^IXIC': 'Nasdaq Composite',
    '^DJI': 'Dow Jones Industrial Average',
  };
  return special[symbol] || `${symbol} stock`;
}

function cleanLink(input) {
  let link = decodeEntities(String(input || '').trim());
  if (link.startsWith('<![CDATA[')) link = link.replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '');
  if (!/^https?:\/\//i.test(link)) return '';
  link = link.replace(/&amp;/g, '&').trim();
  // Bing News RSS wraps publisher links in an apiclick redirect. Unwrap when possible.
  try {
    const parsed = new URL(link);
    if (/(^|\.)bing\.com$/i.test(parsed.hostname) && parsed.searchParams.get('url')) {
      const target = parsed.searchParams.get('url');
      if (target && /^https?:\/\//i.test(target)) return target.trim();
    }
  } catch {
    // Keep the original link if it cannot be parsed.
  }
  return link;
}

function truncate(text, maxLength = 210) {
  if (!text) return '';
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > 120 ? lastSpace : maxLength).trim()}…`;
}

function parseRss(xml, fallbackSource) {
  const items = [];
  const blocks = String(xml || '').match(/<item\b[^>]*>([\s\S]*?)<\/item>/gi) || [];
  for (const block of blocks) {
    const rawBlock = block.replace(/^<item\b[^>]*>/i, '').replace(/<\/item>$/i, '');
    let title = cleanText(extractTag(rawBlock, 'title'));
    const link = cleanLink(extractTag(rawBlock, 'link')) || cleanLink(extractTag(rawBlock, 'guid'));
    const rawDescription =
      extractTag(rawBlock, 'description') || extractTag(rawBlock, 'content:encoded') || extractTag(rawBlock, 'summary');
    const source =
      cleanText(extractTag(rawBlock, 'source')) ||
      cleanText(extractTag(rawBlock, 'News:Source')) ||
      fallbackSource;
    // Google News style titles end with " - Publisher"; drop the suffix because the source is shown separately.
    if (source) {
      const suffix = ` - ${source}`;
      if (title.toLowerCase().endsWith(suffix.toLowerCase())) title = title.slice(0, -suffix.length).trim();
    }
    let summary = cleanText(rawDescription);
    if (summary && title) {
      const lowerTitle = title.toLowerCase();
      const lowerSummary = summary.toLowerCase();
      if (lowerSummary === lowerTitle) {
        summary = '';
      } else if (lowerSummary.startsWith(lowerTitle)) {
        // Some feeds repeat the headline (and publisher) as the description.
        const rest = summary.slice(title.length).replace(/^[\s\-–—|:·]+/, '').trim();
        if (!rest || rest.toLowerCase() === source.toLowerCase()) summary = '';
        else summary = rest;
      }
    }
    const pubDateRaw =
      extractTag(rawBlock, 'pubDate') || extractTag(rawBlock, 'dc:date') || extractTag(rawBlock, 'published');
    let publishedAt = Date.parse(cleanText(pubDateRaw));
    if (!Number.isFinite(publishedAt)) publishedAt = Date.now();

    if (!title || !link) continue;
    items.push({
      id: `${source}-${link}`.slice(0, 300),
      title,
      summary: truncate(summary),
      source,
      publishedAt,
      link,
      ticker: null,
    });
  }
  return items;
}

function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function mergeNews(...lists) {
  const seen = new Map();
  for (const list of lists) {
    for (const item of list || []) {
      if (!item || !item.title || !item.link) continue;
      const key = normalizeTitle(item.title);
      if (!key) continue;
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, { ...item });
      } else if (!existing.summary && item.summary) {
        existing.summary = item.summary;
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) => b.publishedAt - a.publishedAt);
}

async function yahooSearchNews(query, count = 8) {
  const queryString = new URLSearchParams({
    q: query,
    quotesCount: '0',
    newsCount: String(count),
    enableFuzzyQuery: 'false',
  }).toString();
  let lastError = null;
  for (const host of YAHOO_SEARCH_HOSTS) {
    try {
      const json = await getJson(`${host}/v1/finance/search?${queryString}`);
      const news = Array.isArray(json?.news) ? json.news : [];
      return news
        .map((item) => {
          const link = cleanLink(item.link);
          const title = cleanText(item.title);
          const source = cleanText(item.publisher) || 'Yahoo Finance';
          const publishedAt = Number.isFinite(item.providerPublishTime)
            ? item.providerPublishTime * 1000
            : Date.now();
          return {
            id: `${source}-${link || title}`.slice(0, 300),
            title,
            summary: truncate(cleanText(item.summary || item.description || '')),
            source,
            publishedAt,
            link,
            ticker: null,
          };
        })
        .filter((item) => item.title && item.link);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Yahoo news search failed');
}

async function loadFeed(feed) {
  const xml = await getText(feed.url, { timeoutMs: 9000 });
  return parseRss(xml, feed.source);
}

async function loadBingNews(symbol, count = 10) {
  const query = encodeURIComponent(newsQueryForSymbol(symbol));
  const xml = await getText(`https://www.bing.com/news/search?q=${query}&format=rss&count=${count}`, {
    timeoutMs: 7000,
  });
  return parseRss(xml, 'Bing News').slice(0, count);
}

async function loadGoogleNews(symbol, count = 10) {
  const query = encodeURIComponent(newsQueryForSymbol(symbol));
  const xml = await getText(`https://news.google.com/rss/search?q=${query}&hl=en-US&gl=US&ceid=US:en`, {
    timeoutMs: 7000,
  });
  return parseRss(xml, 'Google News').slice(0, count);
}

export async function getMarketNews() {
  return cached(
    'news:market',
    4 * 60 * 1000,
    async () => {
      const results = await Promise.allSettled([loadFeed(FEED_CNBC), loadFeed(FEED_MARKETWATCH)]);
      const lists = results.map((result) => (result.status === 'fulfilled' ? result.value : []));
      for (const result of results) {
        if (result.status === 'rejected') {
          console.warn(`[news] market feed failed: ${result.reason?.message || result.reason}`);
        }
      }
      const merged = mergeNews(...lists);
      if (!merged.length) throw new Error('News feeds are unavailable right now.');
      return merged.slice(0, 40);
    },
    { staleMs: 12 * 60 * 60 * 1000, label: 'market news' }
  );
}

export async function getPerStockNews(symbol) {
  return cached(
    `news:stock:${symbol}`,
    5 * 60 * 1000,
    async () => {
      const rssUrl = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
      let items = [];
      try {
        const xml = await getText(rssUrl, { timeoutMs: 9000 });
        items = parseRss(xml, 'Yahoo Finance');
      } catch (err) {
        console.warn(`[news] Yahoo RSS failed for ${symbol}: ${err.message}`);
      }

      if (items.length < 4) {
        try {
          const searchItems = await yahooSearchNews(newsQueryForSymbol(symbol), 8);
          items = mergeNews(items, searchItems);
        } catch (err) {
          console.warn(`[news] Yahoo search news failed for ${symbol}: ${err.message}`);
        }
      }

      if (items.length < 4) {
        try {
          // Bing includes descriptions and publisher links, so it is the preferred fallback.
          items = mergeNews(items, await loadBingNews(symbol, 10));
        } catch (err) {
          console.warn(`[news] Bing News fallback failed for ${symbol}: ${err.message}`);
        }
      }

      if (items.length < 4) {
        try {
          items = mergeNews(items, await loadGoogleNews(symbol, 10));
        } catch (err) {
          console.warn(`[news] Google News fallback failed for ${symbol}: ${err.message}`);
        }
      }

      if (!items.length) throw new Error(`No news is available for ${symbol} right now.`);
      return mergeNews(items)
        .slice(0, 14)
        .map((item) => ({ ...item, ticker: symbol }));
    },
    { staleMs: 12 * 60 * 60 * 1000, label: `news ${symbol}` }
  );
}

export async function getNewsForSymbols(symbols, { limit = 40 } = {}) {
  const unique = Array.from(new Set(symbols.map((s) => String(s).toUpperCase()))).slice(0, 12);
  if (!unique.length) return { items: [], symbols: [], failed: [] };
  const results = await Promise.allSettled(unique.map((symbol) => getPerStockNews(symbol)));
  const lists = [];
  const failed = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') lists.push(result.value);
    else failed.push({ symbol: unique[index], error: result.reason?.message || 'News unavailable' });
  });
  const merged = mergeNews(...lists);
  return {
    // limit 0 keeps every item so the caller can order by list priority before it caps the feed.
    items: limit > 0 ? merged.slice(0, limit) : merged,
    symbols: unique,
    failed,
  };
}
