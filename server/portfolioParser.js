// Reads holdings from OCR text of a portfolio screenshot.
// The parser is generous: it returns its best guess for each row and leaves unclear fields empty.
// The app shows an editable preview before anything is saved.

export const MAX_PARSED_ROWS = 50;

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'SEK', 'NOK', 'DKK', 'PLN', 'HKD', 'SGD', 'NZD', 'CNY'];

// ---------------------------------------------------------------------------
// Numbers: handles US (1,234.56) and German (1.234,56) formats plus currency signs.
// ---------------------------------------------------------------------------
export function parseNumberToken(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (raw === null || raw === undefined) return null;
  let text = String(raw).trim();
  if (!text) return null;
  text = text
    .replace(/[$€£¥]/g, '')
    .replace(/\b(?:USD|EUR|GBP|CHF|CAD|AUD|JPY|SEK|NOK|DKK|PLN|HKD|SGD|NZD|CNY)\b/gi, '')
    .replace(/[\s\u00a0\u202f']/g, '')
    .replace(/[.,]+$/, '');
  if (!/^\d[\d.,]*$/.test(text)) return null;
  const hasDot = text.includes('.');
  const hasComma = text.includes(',');
  if (hasDot && hasComma) {
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) {
      // 1.234,56 -> German
      text = text.replace(/\./g, '').replace(',', '.');
    } else {
      // 1,234.56 -> US
      text = text.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = text.split(',');
    if (parts.length > 2) {
      if (!parts.slice(1).every((part) => part.length === 3)) return null;
      text = parts.join('');
    } else {
      const [intPart, frac] = parts;
      if (frac.length === 0) return null;
      // 1,234 -> US thousands; 2,38095 or 0,125 or 12,5 -> decimal comma; 1234,567 -> decimal comma
      if (frac.length === 3 && intPart.length >= 1 && intPart.length <= 3 && !/^0+$/.test(intPart)) {
        text = `${intPart}${frac}`;
      } else {
        text = `${intPart}.${frac}`;
      }
    }
  } else if (hasDot) {
    const parts = text.split('.');
    if (parts.length > 2) {
      if (!parts.slice(1).every((part) => part.length === 3)) return null;
      text = parts.join('');
    } else {
      const [intPart, frac] = parts;
      if (frac.length === 0) return null;
      // 1.234 -> German thousands; 2.38095 or 0.125 -> decimal dot; 1234.567 -> decimal dot
      if (frac.length === 3 && intPart.length >= 1 && intPart.length <= 3 && !/^0+$/.test(intPart)) {
        text = `${intPart}${frac}`;
      } else {
        text = `${intPart}.${frac}`;
      }
    }
  }
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Dates: ISO, DD.MM.YYYY, MM/DD/YYYY, DD-MM-YYYY and month names (English + German).
// Dates in the future or invalid dates are ignored (never guessed).
// ---------------------------------------------------------------------------
const MONTH_NAMES = {
  jan: 1, january: 1, januar: 1, jän: 1, jaen: 1,
  feb: 2, february: 2, februar: 2,
  mar: 3, march: 3, mär: 3, maer: 3, märz: 3, maerz: 3, mrz: 3,
  apr: 4, april: 4,
  may: 5, mai: 5,
  jun: 6, june: 6, juni: 6,
  jul: 7, july: 7, juli: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, okt: 10, oktober: 10,
  nov: 11, november: 11,
  dec: 12, december: 12, dez: 12, dezember: 12,
};

function pad2(value) {
  return String(value).padStart(2, '0');
}

export function todayDateString(now = Date.now()) {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function isoFromParts(year, month, day, today) {
  let y = year;
  const currentYear = Number(today.slice(0, 4));
  if (y < 100) {
    y += 2000;
    if (y > currentYear) y -= 100;
  }
  if (!Number.isInteger(y) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (y < 1970) return null;
  const date = new Date(Date.UTC(y, month - 1, day));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const iso = `${y}-${pad2(month)}-${pad2(day)}`;
  if (iso > today) return null;
  return iso;
}

export function findDatesInText(text, today = todayDateString()) {
  const source = String(text || '');
  const out = [];
  const add = (match, candidate) => {
    if (!candidate) return;
    const index = match.index ?? 0;
    if (out.some((item) => item.index === index)) return;
    out.push({ index, end: index + match[0].length, iso: candidate });
  };
  for (const match of source.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) {
    add(match, isoFromParts(Number(match[1]), Number(match[2]), Number(match[3]), today));
  }
  for (const match of source.matchAll(/\b(\d{1,2})\.(\d{1,2})\.(\d{2,4})\b/g)) {
    add(match, isoFromParts(Number(match[3]), Number(match[2]), Number(match[1]), today));
  }
  for (const match of source.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g)) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const year = Number(match[3]);
    let iso = null;
    if (a > 12 && b <= 12) iso = isoFromParts(year, b, a, today);
    else if (b > 12 && a <= 12) iso = isoFromParts(year, a, b, today);
    else if (a <= 12 && b <= 12) iso = isoFromParts(year, a, b, today);
    add(match, iso);
  }
  for (const match of source.matchAll(/\b(\d{1,2})-(\d{1,2})-(\d{4})\b/g)) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const year = Number(match[3]);
    let iso = null;
    if (a > 12 && b <= 12) iso = isoFromParts(year, b, a, today);
    else if (b > 12 && a <= 12) iso = isoFromParts(year, a, b, today);
    else iso = isoFromParts(year, b, a, today);
    add(match, iso);
  }
  for (const match of source.matchAll(/\b([A-Za-zÄÖÜäöü]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2,4})\b/g)) {
    const month = MONTH_NAMES[match[1].toLowerCase()];
    if (month) add(match, isoFromParts(Number(match[3]), month, Number(match[2]), today));
  }
  for (const match of source.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\.?\s+([A-Za-zÄÖÜäöü]{3,9})\.?,?\s+(\d{2,4})\b/g)) {
    const month = MONTH_NAMES[match[2].toLowerCase()];
    if (month) add(match, isoFromParts(Number(match[3]), month, Number(match[1]), today));
  }
  return out.sort((a, b) => a.index - b.index);
}

// ---------------------------------------------------------------------------
// Symbols and company names
// ---------------------------------------------------------------------------
const STOPWORDS = new Set(
  `USD EUR GBP CHF CAD AUD JPY SEK NOK DKK PLN HKD SGD NZD CNY
  STK STCK STUCK STUECK STUECKE SHARES SHARE STOCKS STOCK UNITS UNIT COINS COIN
  ANTEIL ANTEILE MENGE BESTAND QTY QUANTITY POSITION POSITIONEN POSITIONS DEPOT
  PRICE PREIS KURS KAUFKURS EINSTAND EINSTANDSPREIS EINSTANDSKURS DURCHSCHNITTSPREIS DURCHSCHNITT DURCHSCHNITTLICH
  AVG AVERAGE COST BASIS TOTAL SUM SUMME GESAMT GESAMTWERT VALUE WERT BETRAG AMOUNT INVESTED INVESTMENT INVESTITION
  KAUFSUMME KAUFBETRAG EINSATZ DEPOTUEBERSICHT DEPOTÜBERSICHT PORTFOLIO ORDER ORDERS TRADE TRADES KAUF VERKAUF BUY SELL SOLD BOUGHT
  PURCHASE DATE DATUM KAUFDATUM GEKAUFT ERWORBEN SEIT AKTIE AKTIEN ETF ETFS FONDS FOND CRYPTO KRYPTO KRYPTOWAEHRUNGEN KRYPTOWÄHRUNGEN
  UEBERSICHT ÜBERSICHT OVERVIEW HOLDINGS HOLDING INVESTMENTS GAIN LOSS GEWINN VERLUST TODAY HEUTE TAGESGEWINN RENDITE PERFORMANCE
  INFO MORE UND AND THE FOR NEW NAME NAMES SYMBOL TICKER ISIN WKN NR NO ID ST SA AG INC CORP CORPORATION LTD PLC GMBH KG NV SE CO GROUP USA NA
  SCALABLE CAPITAL ROBINHOOD REPUBLIC SAVINGS PLAN SPARPLAN STATUS AUSFUEHRUNG AUSGEFUEHRT WATCHLIST ACCOUNT KONTO CASH SUMMARY DETAILS DETAIL
  ANALYSE ANALYSIS FAVORITES FAVORITEN HOME DASHBOARD NASDAQ NYSE NYSEARCA AMEX XETRA FRA LSE TRADEGATE GETTEX SIX TSX ASX BINANCE OTC
  MON TUE WED THU FRI SAT SUN JAN FEB MAR MRZ APR MAY MAI JUN JUL AUG SEP SEPT OCT OKT NOV DEC DEZ
  AKTIENKAUF WERTPAPIERE WERTPAPIER STUECKPREIS KAUFABRECHNUNG ABRECHNUNG QUARTAL JAHR TAGE TAG MONAT MONATE
  MARKET MARKT ORDERS HISTORY VERLAUF ÜBERSICHT SUCHEN SEARCH SETTINGS EINSTELLUNGEN`.split(/\s+/).filter(Boolean)
);

const CRYPTO_ALIASES = {
  BTC: 'BTC-USD',
  ETH: 'ETH-USD',
  SOL: 'SOL-USD',
  XRP: 'XRP-USD',
  DOGE: 'DOGE-USD',
  ADA: 'ADA-USD',
  LTC: 'LTC-USD',
  BCH: 'BCH-USD',
  DOT: 'DOT-USD',
  AVAX: 'AVAX-USD',
  LINK: 'LINK-USD',
};

// [name pattern, symbol, display name]. Longer patterns are tried first.
const KNOWN_NAMES = [
  ['advanced micro devices', 'AMD', 'Advanced Micro Devices'],
  ['taiwan semiconductor', 'TSM', 'Taiwan Semiconductor'],
  ['deutsche telekom', 'DTE.DE', 'Deutsche Telekom'],
  ['berkshire hathaway', 'BRK.B', 'Berkshire Hathaway'],
  ['johnson\\s*(?:&|and)\\s*johnson', 'JNJ', 'Johnson & Johnson'],
  ['procter\\s*(?:&|and)\\s*gamble', 'PG', 'Procter & Gamble'],
  ['bank of america', 'BAC', 'Bank of America'],
  ['goldman sachs', 'GS', 'Goldman Sachs'],
  ['lockheed martin', 'LMT', 'Lockheed Martin'],
  ['meta platforms', 'META', 'Meta Platforms'],
  ['novo nordisk', 'NVO', 'Novo Nordisk'],
  ['coca[\\s-]?cola', 'KO', 'Coca-Cola'],
  ['spdr\\s+s\\s*&?\\s*p\\s*500', 'SPY', 'SPDR S&P 500 ETF'],
  ['vanguard\\s+s\\s*&?\\s*p\\s*500', 'VOO', 'Vanguard S&P 500 ETF'],
  ['ishares\\s+(?:core\\s+)?s\\s*&?\\s*p\\s*500', 'IVV', 'iShares Core S&P 500 ETF'],
  ['invesco\\s+qqq', 'QQQ', 'Invesco QQQ'],
  ['ishares\\s+msci\\s+world', 'URTH', 'iShares MSCI World'],
  ['mcdonald', 'MCD', "McDonald's"],
  ['home depot', 'HD', 'Home Depot'],
  ['microsoft', 'MSFT', 'Microsoft'],
  ['nvidia', 'NVDA', 'NVIDIA'],
  ['spotify', 'SPOT', 'Spotify'],
  ['starbucks', 'SBUX', 'Starbucks'],
  ['salesforce', 'CRM', 'Salesforce'],
  ['palantir', 'PLTR', 'Palantir'],
  ['coinbase', 'COIN', 'Coinbase'],
  ['broadcom', 'AVGO', 'Broadcom'],
  ['jpmorgan', 'JPM', 'JPMorgan'],
  ['pepsico', 'PEP', 'PepsiCo'],
  ['walmart', 'WMT', 'Walmart'],
  ['costco', 'COST', 'Costco'],
  ['paypal', 'PYPL', 'PayPal'],
  ['shopify', 'SHOP', 'Shopify'],
  ['airbnb', 'ABNB', 'Airbnb'],
  ['netflix', 'NFLX', 'Netflix'],
  ['amazon', 'AMZN', 'Amazon'],
  ['alphabet', 'GOOGL', 'Alphabet'],
  ['google', 'GOOGL', 'Alphabet'],
  ['tesla', 'TSLA', 'Tesla'],
  ['apple', 'AAPL', 'Apple'],
  ['intel', 'INTC', 'Intel'],
  ['oracle', 'ORCL', 'Oracle'],
  ['adobe', 'ADBE', 'Adobe'],
  ['disney', 'DIS', 'Disney'],
  ['exxon', 'XOM', 'Exxon Mobil'],
  ['chevron', 'CVX', 'Chevron'],
  ['pfizer', 'PFE', 'Pfizer'],
  ['boeing', 'BA', 'Boeing'],
  ['siemens', 'SIE.DE', 'Siemens'],
  ['allianz', 'ALV.DE', 'Allianz'],
  ['airbus', 'AIR.PA', 'Airbus'],
  ['visa', 'V', 'Visa'],
  ['meta', 'META', 'Meta'],
  ['uber', 'UBER', 'Uber'],
  ['amd', 'AMD', 'AMD'],
  ['sap', 'SAP', 'SAP'],
  ['asml', 'ASML', 'ASML'],
  ['bitcoin', 'BTC-USD', 'Bitcoin'],
  ['ethereum', 'ETH-USD', 'Ethereum'],
  ['solana', 'SOL-USD', 'Solana'],
  ['dogecoin', 'DOGE-USD', 'Dogecoin'],
  ['cardano', 'ADA-USD', 'Cardano'],
  ['ripple', 'XRP-USD', 'XRP'],
].sort((a, b) => b[0].length - a[0].length);

const KNOWN_NAME_PATTERNS = KNOWN_NAMES.map(([pattern, symbol, name]) => ({
  regex: new RegExp(`(^|[^A-Za-z0-9])(${pattern})(?![A-Za-z0-9])`, 'i'),
  symbol,
  name,
}));

function findKnownName(line) {
  for (const item of KNOWN_NAME_PATTERNS) {
    const match = item.regex.exec(line);
    if (!match) continue;
    const start = match.index + match[1].length;
    return { symbol: item.symbol, name: item.name, index: start, length: match[2].length };
  }
  return null;
}

function isPrecededByNumber(line, index) {
  return /\d[\d.,]*\s*$/.test(line.slice(Math.max(0, index - 16), index));
}

function findExplicitSymbols(line, mapped) {
  const found = [];
  const mappedRange = mapped ? [mapped.index, mapped.index + mapped.length] : null;
  const add = (raw, index, priority) => {
    let symbol = String(raw || '').trim().toUpperCase().replace(/[.,;:]+$/, '');
    if (!symbol) return;
    if (!/^[A-Z]{1,5}(?:[.\-][A-Z]{1,4})?$/.test(symbol)) return;
    if (STOPWORDS.has(symbol)) return;
    if (mappedRange && index >= mappedRange[0] && index < mappedRange[1]) return;
    if (CRYPTO_ALIASES[symbol]) {
      if (priority === 0) {
        // $BTC or (BTC) is clearly a ticker, keep the alias.
        symbol = CRYPTO_ALIASES[symbol];
      } else if (isPrecededByNumber(line, index)) {
        // "0.015 BTC" uses BTC as a unit, not a symbol.
        return;
      } else {
        symbol = CRYPTO_ALIASES[symbol];
      }
    }
    if (symbol.length < 2 && priority > 0) return;
    if (found.some((item) => item.symbol === symbol)) return;
    found.push({ symbol, index, priority });
  };

  // Exchange-qualified ticker, e.g. NASDAQ: AAPL
  for (const match of line.matchAll(
    /\b(?:NASDAQ|NYSE\s?ARCA|NYSE|AMEX|XETRA|FRA|LSE|TRADEGATE|GETTEX|SIX|TSX|ASX|CRYPTO|BINANCE)[\s:]+([A-Za-z][A-Za-z0-9.\-]{0,9})\b/gi
  )) {
    add(match[1], match.index, 0);
  }
  // Cashtag, e.g. $AAPL
  for (const match of line.matchAll(/\$([A-Za-z]{1,5}(?:[.\-][A-Za-z]{1,4})?)\b/g)) {
    add(match[1], match.index, 0);
  }
  // Parenthesized ticker, e.g. (AAPL)
  for (const match of line.matchAll(/\(([A-Z]{2,5}(?:[.\-][A-Z]{1,4})?)\)/g)) {
    add(match[1], match.index, 0);
  }
  // Generic uppercase ticker, e.g. AAPL, SIE.DE, BTC-USD, BRK.B
  for (const match of line.matchAll(/\b([A-Z]{2,5}(?:[.\-][A-Z]{1,4})?)\b/g)) {
    add(match[1], match.index, 1);
  }
  return found.sort((a, b) => a.priority - b.priority || a.index - b.index);
}

function detectIdentity(line) {
  const mapped = findKnownName(line);
  const explicit = findExplicitSymbols(line, mapped);
  const explicitSymbol = explicit[0]?.symbol || null;
  const mappedSymbol = mapped?.symbol || null;
  return {
    explicitSymbol,
    mappedSymbol,
    mappedName: mapped?.name || null,
    symbol: explicitSymbol || mappedSymbol || '',
  };
}

// ---------------------------------------------------------------------------
// Lines that are only UI words are not company-name hints.
// ---------------------------------------------------------------------------
const NOISE_LINE = new RegExp(
  `^(?:${[
    'portfolio', 'depot', 'depotübersicht', 'depotuebersicht', 'investing', 'investments', 'investment', 'positions?', 'holdings?',
    'aktien', 'etfs?', 'fonds', 'krypto(?:währungen|waehrungen)?', 'crypto', 'übersicht', 'uebersicht', 'overview', 'watchlist',
    'account', 'konto', 'vermögen', 'vermoegen', 'gesamtvermögen', 'cash', 'orders?', 'history', 'verlauf', 'performance',
    'analyse', 'analysis', 'summary', 'details?', 'trade republic', 'scalable(?: capital)?', 'robinhood', 'watchlists?',
    'individual', 'retirement', 'stocks?(?:\\s*&\\s*etfs?)?', 'buying power', 'kaufkraft', 'margin', 'options?', 'auswahl',
    'entdecken', 'discover', 'search', 'suchen', 'settings', 'einstellungen', 'profile', 'profil', 'logout', 'sign out',
    'help', 'hilfe', 'notifications?', 'benachrichtigungen', 'documents?', 'dokumente', 'statements?', 'transactions?',
    'transaktionen', 'activity', 'aktivität', 'dashboard', 'markets?', 'märkte', 'maerkte', 'news', 'favorites', 'favoriten',
    'recents?', 'zuletzt', 'alle anzeigen', 'show all', 'view all', 'top movers', 'trending', 'entdecken sie', 'mein depot',
  ].join('|')})[\\s:•·|\\-]*$`,
  'i'
);

const LABEL_ONLY = new RegExp(
  `^(?:${[
    'name', 'symbol', 'ticker', 'quantity', 'qty', 'shares?', 'units?', 'coins?', 'stück', 'stueck', 'stuck', 'stk\\.?', 'anteile?',
    'menge', 'price', 'preis', 'kurs', 'kaufkurs', 'einstand(?:skurs|spreis)?', 'durchschnitt(?:skurs|spreis)?', 'avg\\.?',
    'average(?:\\s+(?:buy\\s+)?price|\\s+cost(?:\\s+basis)?)?', 'buy\\s+price', 'purchase\\s+price', 'cost\\s+basis',
    'amount(?:\\s+invested)?', 'total(?:\\s+invested)?', 'invested', 'value', 'wert', 'date', 'datum', 'kaufdatum', 'gekauft',
    'gain(?:\\s*\\/\\s*loss)?', 'gewinn(?:\\s*\\/\\s*verlust)?', "today'?s?\\s+(?:return|change|gain)?", 'return', 'rendite',
    'current\\s+price', 'aktueller\\s+kurs', 'market\\s+value', 'positions?', 'orders?', 'more', 'details?', 'edit', 'add',
    'sell', 'buy', 'kaufen', 'verkaufen', 'avg\\.?\\s+buy', 'avg\\.?\\s+price', 'einstandskurs', 'stückpreis', 'order',
  ].join('|')})(?:\\s*[:•·|\\-]?\\s*)$`,
  'i'
);

const HEADER_WORDS = new Set(
  `ticker symbol name names quantity qty shares share stock stocks price prices avg average buy buying cost costs basis date dates total value invested amount current market gain gains loss losses return returns pcs piece pieces units unit coin coins stück stueck stuck stk anteil anteile menge kurs preis kaufkurs einstand einstandskurs einstandspreis datum kaufdatum wert gesamt summe betrag investiert position positions order orders trade trades sell sold purchase purchased bought performance today today's täglich tag gewinn verlust rendite broker account depot type side status isin wkn nr number numbers transaction transactions fee fees qty.`.split(/\s+/).filter(Boolean)
);

function looksLikeNameHint(line) {
  const clean = line.trim().replace(/[:•·|]+$/g, '').trim();
  if (clean.length < 3 || clean.length > 48) return null;
  if (/\d/.test(clean) || /[$€£¥@]/.test(clean) || /https?:/i.test(clean)) return null;
  if (NOISE_LINE.test(clean) || LABEL_ONLY.test(clean)) return null;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 5) return null;
  if (!/[A-Za-zÄÖÜäöü]{2,}/.test(clean)) return null;
  if (words.length === 1 && clean.replace(/[^A-Za-zÄÖÜäöü]/g, '').length < 3) return null;
  // A table header (for example "Ticker Quantity Price Date") is not a company name.
  const labelWords = words.map((word) => word.toLowerCase().replace(/[^a-zäöüß'.]/g, '')).filter(Boolean);
  if (labelWords.length > 0 && labelWords.every((word) => HEADER_WORDS.has(word))) return null;
  // Must look like a name: start with a capital letter or be all caps.
  if (!/^[A-ZÄÖÜ]/.test(clean)) return null;
  return clean;
}

// ---------------------------------------------------------------------------
// Number scanning inside a line (dates, percentages, times, fund names are removed first)
// ---------------------------------------------------------------------------
const QTY_BEFORE = /(?:quantity|qty|shares?|units?|coins?|stück|stueck|stuck|stk\.?|anteile?|anteil|menge|bestand)\s*[:=]?\s*(?:x\s*)?$/i;
const PRICE_STRONG_BEFORE =
  /(?:kaufkurs|einstandskurs|einstandspreis|einstand|durchschnittskurs|durchschnittspreis|buy\s*price|purchase\s*price|avg\.?\s*(?:buy\s*)?price|average\s*(?:buy\s*)?price|avg\.?\s*cost(?:\s*basis)?|average\s*cost(?:\s*basis)?|cost\s*basis|price\s*paid|paid\s*price|einstandswert)\s*[:=]?\s*[$€£]?\s*$/i;
const PRICE_WEAK_BEFORE = /(?:price|kurs|preis)\s*[:=]?\s*[$€£]?\s*$/i;
const PRICE_CONTEXT_BEFORE = /(?:current|aktuell\w*|live|market|markt|today|heute|day|tage|52|week|woche|high|low|hoch|tief|daily|täglich|taeglich)\s*[:=]?\s*$/i;
const AMOUNT_BEFORE = /(?:amount\s*invested|total\s*invested|invested\s*amount|invested|kaufsumme|kaufbetrag|investition|einsatz|cost\s*basis\s*total|total\s*cost|gesamtbetrag)\s*[:=]?\s*[$€£]?\s*$/i;
const QTY_UNIT_AFTER = /^\s?(?:stk\.?|stück|stueck|stuck|shares?|anteile?|anteil|units?|coins?|stücks?)(?![A-Za-z])/i;
const PRICE_SUFFIX_AFTER = /^\s?(?:per\s*share|pro\s*stück|je\s*stück|avg\.?|average|kurs|preis)(?![A-Za-z])/i;
const AMOUNT_AFTER = /^\s?(?:total\s*invested|invested|investiert|kaufsumme|gesamtbetrag|amount\s*invested|total\s*cost|kosten|cost\s*basis)(?![A-Za-z])/i;
const UNIT_WORDS = /^\s?(?:stk\.?|stück|stueck|stuck|shares?|anteile?|anteil|units?|coins?|stücks?)(?![A-Za-z])/i;

function prepareScanText(line, dates) {
  let text = ` ${line} `;
  // Remove dates (work from the end so indexes stay valid).
  const sorted = [...dates].sort((a, b) => b.index - a.index);
  for (const date of sorted) {
    text = `${text.slice(0, date.index)}${' '.repeat(Math.max(1, date.end - date.index))}${text.slice(date.end)}`;
  }
  return text
    .replace(/\b(?:WKN|ISIN)\s*[:#]?\s*[A-Z0-9]{6,12}\b/gi, ' ')
    .replace(/\bS\s*&\s*P\s*500\b/gi, ' ')
    .replace(/\b(?:MSCI\s+World|FTSE\s+100|NASDAQ\s+100|EURO\s+STOXX\s+50|STOXX\s+50|DAX\s+40)\b/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?[xX]\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');
}

function scanNumbers(line, dates) {
  const text = prepareScanText(line, dates);
  const out = [];
  const pattern = /([$€£]\s?)?(\d(?:[\d.,]*\d)?)(\s?(?:[$€£]|(?:USD|EUR|GBP|CHF)(?![A-Za-z])))?(\s?(?:stk\.?|stück|stueck|stuck|shares?|anteile?|anteil|units?|coins?|stücks?)(?![A-Za-z]))?/gi;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    const beforeChar = text[index - 1] || ' ';
    if (/[A-Za-z0-9]/.test(beforeChar)) continue;
    const afterChar = text[index + match[0].length] || ' ';
    if (/[A-Za-z]/.test(afterChar)) continue;
    const rawNumber = match[2];
    const value = parseNumberToken(rawNumber);
    if (value === null || value <= 0) continue;
    const before = text.slice(Math.max(0, index - 32), index);
    const after = text.slice(index + match[0].length, index + match[0].length + 30);
    const currencySuffix = (match[3] || '').trim();
    const hasCurrency = Boolean(match[1]) || /[$€£]|USD|EUR|GBP|CHF/i.test(currencySuffix);
    const hasQtyUnit = Boolean(match[4]) || QTY_UNIT_AFTER.test(after);
    const qtyLabel = hasQtyUnit || QTY_BEFORE.test(before);
    const priceStrong = PRICE_STRONG_BEFORE.test(before) || PRICE_SUFFIX_AFTER.test(after);
    const priceWeak = PRICE_WEAK_BEFORE.test(before) && !PRICE_CONTEXT_BEFORE.test(before);
    const amountLabel = AMOUNT_BEFORE.test(before) || AMOUNT_AFTER.test(after);
    const plainInteger = !/[.,]/.test(rawNumber) && Number.isInteger(value);
    const yearLike = plainInteger && value >= 1900 && value <= 2100 && !hasCurrency && !qtyLabel && !priceStrong && !priceWeak && !amountLabel;
    if (yearLike) continue;
    out.push({
      raw: match[0].trim(),
      value,
      hasCurrency,
      hasQtyUnit,
      qtyLabel,
      priceStrong,
      priceWeak,
      amountLabel,
      index,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Row building
// ---------------------------------------------------------------------------
function roundQuantity(value) {
  return Math.round(value * 1e8) / 1e8;
}

function roundPrice(value) {
  return Math.round(value * 1e6) / 1e6;
}

function extractFields(entries, today) {
  // Buy date: prefer a date with a label (bought, Kaufdatum, ...), else the first date that is not an "as of" date.
  let buyDate = null;
  const dateLabel = /(?:kaufdatum|gekauft|bought|buy\s*date|purchase\s*date|date\s*bought|invested\s*on|datum|date|erworben|seit|trade\s*date|order\s*date|ausgeführt|ausgefuehrt)\s*[:=]?\s*$/i;
  const dateNoise = /(?:as\s+of|stand|today|heute|updated|aktualisiert|gültig|gueltig|quartal|quarter)\s*[:=]?\s*$/i;
  for (const entry of entries) {
    for (const date of entry.dates) {
      const before = entry.raw.slice(Math.max(0, date.index - 28), date.index);
      if (dateLabel.test(before)) {
        buyDate = date.iso;
        break;
      }
    }
    if (buyDate) break;
  }
  if (!buyDate) {
    for (const entry of entries) {
      for (const date of entry.dates) {
        const before = entry.raw.slice(Math.max(0, date.index - 28), date.index);
        if (dateNoise.test(before)) continue;
        buyDate = date.iso;
        break;
      }
      if (buyDate) break;
    }
  }

  const numbers = entries.flatMap((entry) => entry.numbers);
  const used = new Set();
  let quantity = null;
  let price = null;
  let amount = null;

  const qtyLab = numbers.find((item) => item.qtyLabel);
  if (qtyLab) {
    quantity = qtyLab.value;
    used.add(qtyLab);
  }
  const amountLab = numbers.find((item) => item.amountLabel && !used.has(item));
  if (amountLab) {
    amount = amountLab.value;
    used.add(amountLab);
  }

  const priceCandidate =
    numbers.find((item) => !used.has(item) && (item.priceStrong || item.priceWeak)) ||
    numbers.find((item) => !used.has(item) && item.hasCurrency && !item.amountLabel) ||
    null;
  if (priceCandidate) {
    price = priceCandidate.value;
    used.add(priceCandidate);
  }

  const plainPool = () =>
    numbers.filter((item) => !used.has(item) && !item.hasCurrency && !item.amountLabel && !item.priceStrong && !item.priceWeak);

  if (quantity === null) {
    const plain = plainPool();
    if (plain.length >= 1) {
      quantity = plain[0].value;
      used.add(plain[0]);
    }
  }
  if (price === null) {
    const plain = plainPool();
    if (quantity !== null && plain.length >= 1) {
      price = plain[0].value;
      used.add(plain[0]);
    } else if (quantity === null && plain.length >= 2) {
      // Two unlabeled numbers on a line: quantity first, price second (the usual row order).
      quantity = plain[0].value;
      used.add(plain[0]);
      price = plain[1].value;
      used.add(plain[1]);
    }
  }

  // If the screenshot shows the amount invested, work out the missing side.
  if (amount !== null) {
    if (quantity === null && price !== null && price > 0) quantity = roundQuantity(amount / price);
    if ((quantity === null || price === null) && quantity !== null && quantity > 0 && price === null) {
      price = roundPrice(amount / quantity);
    }
  }

  if (quantity !== null && !(quantity > 0)) quantity = null;
  if (price !== null && !(price > 0)) price = null;
  if (quantity !== null) quantity = roundQuantity(quantity);
  if (price !== null) price = roundPrice(price);
  if (quantity !== null && quantity <= 0) quantity = null;
  if (price !== null && price <= 0) price = null;

  return { quantity, buyPrice: price, buyDate };
}

function normalizeLine(line) {
  return String(line || '')
    .replace(/[\u00a0\u202f\u2007]/g, ' ')
    .replace(/[|¦]/g, ' ')
    .replace(/[–—−]/g, '-')
    .replace(/\t+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function blockHasValue(block) {
  return block.entries.some((entry) => entry.numbers.length > 0 || entry.dates.length > 0);
}

function blockHasIdentity(block) {
  return Boolean(block.explicitSymbol || block.mappedSymbol || block.nameHint);
}

function blockSymbol(block) {
  return block.explicitSymbol || block.mappedSymbol || '';
}

function blockName(block) {
  return block.mappedName || block.nameHint || '';
}

export function parseHoldingsFromText(rawText, { today = todayDateString(), maxRows = MAX_PARSED_ROWS } = {}) {
  const text = String(rawText || '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return [];

  const lines = text.split('\n').map(normalizeLine).filter(Boolean);
  const blocks = [];
  let current = null;
  let pendingName = '';

  const newBlock = () => ({ entries: [], explicitSymbol: '', mappedSymbol: '', mappedName: '', nameHint: '' });

  const flush = () => {
    if (!current) return;
    if (blockHasIdentity(current) && blockHasValue(current)) blocks.push(current);
    current = null;
  };

  for (const line of lines) {
    const dates = findDatesInText(line, today);
    const numbers = scanNumbers(line, dates);
    const identity = detectIdentity(line);
    const hasIdentity = Boolean(identity.symbol);
    const hasValue = numbers.length > 0 || dates.length > 0;
    const nameHint = !hasIdentity && !hasValue ? looksLikeNameHint(line) : null;
    if (!hasIdentity && !hasValue && !nameHint) continue;

    const entry = { raw: line, numbers, dates };

    if (hasIdentity) {
      if (current) {
        const currentHasValues = blockHasValue(current);
        const currentSymbol = blockSymbol(current);
        const conflict = Boolean(
          identity.explicitSymbol && current.explicitSymbol && identity.explicitSymbol !== current.explicitSymbol
        );
        if (currentHasValues || conflict || (currentSymbol && identity.symbol !== currentSymbol && !current.explicitSymbol)) {
          flush();
        }
      }
      if (!current) {
        current = newBlock();
        if (pendingName && !blockHasIdentity(current)) current.nameHint = pendingName;
        pendingName = '';
      }
      current.entries.push(entry);
      if (identity.explicitSymbol && !current.explicitSymbol) current.explicitSymbol = identity.explicitSymbol;
      if (identity.mappedSymbol && !current.mappedSymbol) {
        current.mappedSymbol = identity.mappedSymbol;
        current.mappedName = identity.mappedName || '';
      }
      continue;
    }

    if (hasValue) {
      if (!current && pendingName) {
        current = newBlock();
        current.nameHint = pendingName;
        pendingName = '';
      }
      if (current) {
        current.entries.push(entry);
      }
      continue;
    }

    if (nameHint) {
      if (current) {
        if (!blockHasValue(current)) {
          if (!blockSymbol(current) && !current.nameHint) current.nameHint = nameHint;
          else if (!blockSymbol(current) && current.nameHint) current.nameHint = `${current.nameHint} ${nameHint}`.slice(0, 60);
          // If the block already has a symbol/mapped name, a text line is not a second name.
        } else if (!blockSymbol(current)) {
          // Previous row had an unknown name only. A new text line starts the next unknown-name row.
          flush();
          current = newBlock();
          current.nameHint = nameHint;
        }
        // Known-symbol rows ignore extra text lines.
      } else {
        pendingName = nameHint;
      }
    }
  }
  flush();

  const rows = [];
  const seen = new Set();
  for (const block of blocks) {
    const symbol = blockSymbol(block);
    const name = blockName(block);
    if (!symbol && !name) continue;
    const fields = extractFields(block.entries, today);
    if (fields.quantity === null && fields.buyPrice === null && !fields.buyDate) continue;
    const key = `${symbol}|${name.toLowerCase()}|${fields.quantity}|${fields.buyPrice}|${fields.buyDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      symbol,
      name,
      quantity: fields.quantity,
      buyPrice: fields.buyPrice,
      buyDate: fields.buyDate,
      rawText: block.entries.map((entry) => entry.raw).join(' | ').slice(0, 300),
    });
    if (rows.length >= maxRows) break;
  }
  return rows;
}
