export const LEVERAGED_WARNING =
  'Daily leverage. Value can move a lot in one day. Not for long term holding.';

// Curated list for the Browse tab in the add-ticker sheet. Labels are plain words for beginners.
export const DISCOVERY_GROUPS = [
  {
    id: 'leveraged',
    title: 'Leveraged & inverse indexes',
    intro: 'These funds aim to multiply or reverse the daily move of an index.',
    warning: LEVERAGED_WARNING,
    items: [
      {
        symbol: 'TQQQ',
        label: 'Nasdaq 100 3x',
        description: 'Moves about 3 times the Nasdaq 100 each day.',
        name: 'ProShares UltraPro QQQ',
        exchange: 'NASDAQ',
      },
      {
        symbol: 'SQQQ',
        label: 'Nasdaq 100 inverse 3x',
        description: 'Moves about 3 times the opposite of the Nasdaq 100 each day.',
        name: 'ProShares UltraPro Short QQQ',
        exchange: 'NASDAQ',
      },
      {
        symbol: 'UPRO',
        label: 'S&P 500 3x',
        description: 'Moves about 3 times the S&P 500 each day.',
        name: 'ProShares UltraPro S&P500',
        exchange: 'NYSE Arca',
      },
      {
        symbol: 'SPXU',
        label: 'S&P 500 inverse 3x',
        description: 'Moves about 3 times the opposite of the S&P 500 each day.',
        name: 'ProShares UltraPro Short S&P500',
        exchange: 'NYSE Arca',
      },
      {
        symbol: 'UDOW',
        label: 'Dow 3x',
        description: 'Moves about 3 times the Dow Jones Industrial Average each day.',
        name: 'ProShares UltraPro Dow30',
        exchange: 'NYSE Arca',
      },
      {
        symbol: 'TNA',
        label: 'Russell 2000 3x',
        description: 'Moves about 3 times the Russell 2000 index of smaller US companies each day.',
        name: 'Direxion Daily Small Cap Bull 3X Shares',
        exchange: 'NYSE Arca',
      },
      {
        symbol: 'QLD',
        label: 'Nasdaq 100 2x',
        description: 'Moves about 2 times the Nasdaq 100 each day.',
        name: 'ProShares Ultra QQQ',
        exchange: 'NASDAQ',
      },
      {
        symbol: 'SSO',
        label: 'S&P 500 2x',
        description: 'Moves about 2 times the S&P 500 each day.',
        name: 'ProShares Ultra S&P500',
        exchange: 'NYSE Arca',
      },
      {
        symbol: 'QID',
        label: 'Nasdaq 100 inverse 2x',
        description: 'Moves about 2 times the opposite of the Nasdaq 100 each day.',
        name: 'ProShares UltraShort QQQ',
        exchange: 'NASDAQ',
      },
      {
        symbol: 'SDS',
        label: 'S&P 500 inverse 2x',
        description: 'Moves about 2 times the opposite of the S&P 500 each day.',
        name: 'ProShares UltraShort S&P500',
        exchange: 'NYSE Arca',
      },
    ],
  },
  {
    id: 'factors',
    title: 'Factor ETFs',
    intro: 'These funds pick stocks by one trait, such as momentum, value or dividends.',
    warning: null,
    items: [
      {
        symbol: 'MTUM',
        label: 'Momentum',
        description: 'Stocks that have been rising the most.',
        name: 'iShares MSCI USA Momentum Factor ETF',
        exchange: 'CBOE',
      },
      {
        symbol: 'VLUE',
        label: 'Value',
        description: 'Stocks that look cheap compared with their earnings or assets.',
        name: 'iShares MSCI USA Value Factor ETF',
        exchange: 'CBOE',
      },
      {
        symbol: 'QUAL',
        label: 'Quality',
        description: 'Companies with strong finances and steady profits.',
        name: 'iShares MSCI USA Quality Factor ETF',
        exchange: 'CBOE',
      },
      {
        symbol: 'USMV',
        label: 'Low volatility',
        description: 'Stocks that tend to move less than the wider market.',
        name: 'iShares MSCI USA Min Vol Factor ETF',
        exchange: 'CBOE',
      },
      {
        symbol: 'SIZE',
        label: 'Size factor',
        description: 'Stocks of smaller US companies.',
        name: 'iShares MSCI USA Size Factor ETF',
        exchange: 'NYSE Arca',
      },
      {
        symbol: 'SCHD',
        label: 'Dividend',
        description: 'Companies that pay steady dividends.',
        name: 'Schwab U.S. Dividend Equity ETF',
        exchange: 'NYSE Arca',
      },
      {
        symbol: 'RSP',
        label: 'Equal weight S&P 500',
        description: 'All S&P 500 companies, each with the same weight.',
        name: 'Invesco S&P 500 Equal Weight ETF',
        exchange: 'NYSE Arca',
      },
    ],
  },
];

export function listDiscovery() {
  return { leveragedWarning: LEVERAGED_WARNING, groups: DISCOVERY_GROUPS };
}

export function discoveryItems() {
  return DISCOVERY_GROUPS.flatMap((group) =>
    group.items.map((item) => ({ ...item, groupId: group.id, leveraged: group.id === 'leveraged' }))
  );
}

export function findDiscoveryItem(symbol) {
  const value = String(symbol || '').trim().toUpperCase();
  return discoveryItems().find((item) => item.symbol === value) || null;
}

// Used by the offline search fallback so tickers and plain labels like "Nasdaq 100 3x" still match.
export function discoveryDirectoryEntries() {
  return discoveryItems().map((item) => ({
    symbol: item.symbol,
    name: `${item.label} (${item.name})`,
    type: 'ETF',
    exchange: item.exchange,
  }));
}
