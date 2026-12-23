export type Signal = 'Strong Buy' | 'Buy' | 'Hold' | 'Sell' | 'Strong Sell';

export interface Quote {
  symbol: string;
  name: string;
  shortName: string;
  exchange: string;
  currency: string;
  instrumentType: string;
  price: number;
  previousClose: number;
  change: number;
  changePercent: number;
  open: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  volume: number | null;
  marketTime: number;
  marketState: string;
  timezone: string;
  sparkline: number[];
  timestamps: number[];
  source: string;
}

export interface Overview extends Quote {
  inWatchlist: boolean;
  marketCap: number | null;
  peRatio: number | null;
  peBasis: string | null;
  peAsOf: string | null;
  sharesOutstanding: number | null;
  sharesAsOf: string | null;
  avgVolume30: number | null;
}

export interface IndexQuote {
  symbol: string;
  label: string;
  price: number;
  change: number;
  changePercent: number;
  marketState: string;
}

export interface WatchlistItem {
  id: string;
  name: string;
  symbols: string[];
}

export interface WatchlistsResponse {
  watchlists: WatchlistItem[];
  maxWatchlists: number;
  maxSymbols: number;
  maxNameLength: number;
}

export interface WatchlistResponse {
  watchlist: WatchlistItem;
  watchlists: WatchlistItem[];
  symbols: string[];
  quotes: Quote[];
  failed: { symbol: string; error: string }[];
  indices: IndexQuote[];
  marketState: string;
  updatedAt: number;
  refreshMs: number;
}

export interface SearchResult {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
  typeLabel: string;
  sector: string;
}

export interface DiscoveryItem {
  symbol: string;
  label: string;
  description: string;
  name: string;
  exchange: string;
}

export interface DiscoveryGroup {
  id: string;
  title: string;
  intro: string;
  warning: string | null;
  items: DiscoveryItem[];
}

export interface DiscoveryResponse {
  leveragedWarning: string;
  groups: DiscoveryGroup[];
}

export interface AnalysisReason {
  category: string;
  tone: 'positive' | 'negative' | 'neutral';
  text: string;
}

export interface Analysis {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  price: number;
  changePercent: number;
  signal: Signal;
  score: number;
  confidence: 'High' | 'Medium' | 'Low';
  confidenceScore: number;
  summary: string;
  reasons: AnalysisReason[];
  riskNote: string;
  riskLevel: 'Low' | 'Moderate' | 'High' | 'Very high';
  disclaimer: string;
  indicators: Record<string, number | null>;
  generatedAt: number;
  dataBars: number;
  lastBarTime: number | null;
  source: string;
}

export interface ChartPoint {
  t: number;
  c: number;
}

export interface ChartResponse {
  symbol: string;
  range: string;
  interval: string;
  currency: string;
  timezone: string;
  points: ChartPoint[];
  previousClose: number;
  last: number;
  source: string;
}

export type AlertType = 'price_above' | 'price_below' | 'percent_up' | 'percent_down' | 'signal_change';

export interface AlertRule {
  id: string;
  symbol: string;
  type: AlertType;
  value: number | null;
  active: boolean;
  createdAt: number;
  triggeredAt: number | null;
  triggerCount: number;
  lastSignal: Signal | string | null;
  lastScore: number | null;
  lastPrice: number | null;
  lastChangePercent: number | null;
}

export interface AppNotification {
  id: string;
  alertId: string;
  symbol: string;
  type: AlertType;
  title: string;
  body: string;
  createdAt: number;
  read: boolean;
  meta?: Record<string, unknown>;
}

export interface PushConfig {
  enabled: boolean;
  publicKey: string | null;
  deviceCount: number;
}

export interface PushTestResult {
  sent: number;
  failed: number;
  removed: number;
  total: number;
}

export interface AlertsResponse {
  alerts: AlertRule[];
  notifications: AppNotification[];
  unreadCount: number;
  meta: {
    lastCheckedAt: number | null;
    intervalMs: number;
    running: boolean;
  };
  push: PushConfig;
  serverTime: number;
}

export interface NewsItem {
  id: string;
  title: string;
  summary: string;
  source: string;
  publishedAt: number;
  link: string;
  ticker: string | null;
  watchlistId?: string | null;
  watchlistName?: string | null;
  listRank?: number | null;
}

export interface NewsListAllocation {
  id: string;
  name: string;
  rank: number;
  slots: number;
  symbolCount: number;
  symbols: string[];
}

export interface NewsResponse {
  scope: string;
  symbol?: string;
  symbols?: string[];
  items: NewsItem[];
  failed?: { symbol: string; error: string }[];
  lists?: NewsListAllocation[];
  updatedAt: number;
}

export interface HoldingMutationResponse {
  holding: Holding;
  holdings: Holding[];
}

export interface AnalysesResponse {
  analyses: Analysis[];
  failed: { symbol: string; error: string }[];
  symbols: string[];
  updatedAt: number;
}

export type HoldingInputMode = 'shares' | 'amount';

export interface Holding {
  id: string;
  symbol: string;
  quantity: number;
  buyPrice: number;
  buyDate: string;
  note: string;
  broker: string;
  createdAt: number;
  updatedAt: number;
}

export interface PortfolioHoldingRow extends Holding {
  name: string;
  priceAvailable: boolean;
  price: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  currency: string;
  currentValue: number | null;
  invested: number | null;
  profitLoss: number | null;
  profitLossPercent: number | null;
  todayChange: number | null;
  todayChangePercent: number | null;
  allocationPercent: number | null;
  message: string | null;
  source: string | null;
}

export interface PortfolioSummary {
  totalCurrentValue: number;
  totalInvested: number;
  totalProfitLoss: number;
  totalProfitLossPercent: number | null;
  todayChange: number;
  todayChangePercent: number | null;
  holdingCount: number;
  pricedCount: number;
  excludedCount: number;
  currency: string;
}

export interface PortfolioPosition {
  symbol: string;
  name: string;
  lots: number;
  quantity: number;
  avgBuyPrice: number | null;
  invested: number;
  priceAvailable: boolean;
  price: number | null;
  previousClose: number | null;
  currency: string;
  currentValue: number | null;
  profitLoss: number | null;
  profitLossPercent: number | null;
  todayChange: number | null;
  todayChangePercent: number | null;
  message: string | null;
  source: string | null;
}

export interface PortfolioOverviewResponse {
  holdings: PortfolioHoldingRow[];
  positions?: PortfolioPosition[];
  missing: { id: string; symbol: string }[];
  summary: PortfolioSummary | null;
  updatedAt: number;
  refreshMs: number;
  streamerMode?: boolean;
  hidden?: boolean;
}

export interface PortfolioListResponse {
  holdings: Holding[];
  updatedAt: number;
  streamerMode?: boolean;
  hidden?: boolean;
}

export interface AccountSettings {
  streamerMode: boolean;
}

export type CandleTimeframe = '1d' | '1w' | '1m' | '5m' | '15m' | '1h' | '1min' | '10s';

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface CandlesResponse {
  symbol: string;
  name: string;
  timeframe: CandleTimeframe | string;
  interval: string;
  intraday: boolean;
  resampled?: boolean;
  baseInterval?: string | null;
  currency: string;
  timezone: string;
  candles: Candle[];
  previousClose: number;
  last: number;
  source: string;
  note: string | null;
}

export interface LatestCandleResponse {
  symbol: string;
  name: string;
  timeframe: string;
  interval: string;
  intraday: boolean;
  resampled?: boolean;
  baseInterval?: string | null;
  currency: string;
  timezone: string;
  source: string;
  quoteSource?: string;
  note: string | null;
  previousClose: number;
  candle: Candle | null;
  appended: boolean;
  active: boolean;
  marketState: string;
  last: number;
  bucketSeconds: number;
  updatedAt: number;
}

export interface PortfolioMutationResponse {
  holding?: Holding;
  holdings: Holding[];
  added?: number;
  addedHoldings?: Holding[];
}

export interface IdeaMetrics {
  bars: number;
  sma50: number | null;
  sma200: number | null;
  return1M: number | null;
  return3M: number | null;
  volumeAvg10: number | null;
  volumeAvg50: number | null;
  volumeRatio: number | null;
  upWeeks: number | null;
  downWeeks: number | null;
  weeksCounted: number | null;
  priceVsSma50Percent: number | null;
  sma50VsSma200Percent: number | null;
}

export interface StockIdea {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  price: number;
  changePercent: number | null;
  marketCap: number | null;
  peRatio: number | null;
  peBasis: string | null;
  source: string;
  score: number;
  scoreParts: { primary: number; secondary: number };
  reason: string;
  metrics: IdeaMetrics;
}

export interface IdeasResponse {
  buy: StockIdea[];
  short: StockIdea[];
  buyCount: number;
  shortCount: number;
  listLimit: number;
  universeSize: number;
  scanned: number;
  updatedAt: number;
  refreshMs: number;
  shortWarning: string;
  disclaimer: string;
  source: string;
  rules: { buy: string; short: string };
}

export interface ScreenshotRow {
  symbol: string;
  name: string;
  quantity: number | null;
  buyPrice: number | null;
  buyDate: string | null;
  rawText: string;
}

export interface ScreenshotImportResponse {
  rows: ScreenshotRow[];
  rawText: string;
  message: string | null;
}

export type NewsletterKind = 'daily' | 'extra';

export interface NewsletterNewsItem {
  id: string;
  title: string;
  summary: string;
  source: string;
  publishedAt: number;
  link: string;
}

export interface NewsletterIndexMove {
  symbol: string;
  label: string;
  value: number;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
}

export interface NewsletterSectorMove {
  symbol: string;
  label: string;
  value: number;
  changePercent: number | null;
}

export interface NewsletterMover {
  symbol: string;
  name: string;
  price: number;
  changePercent: number;
}

export interface NewsletterPersonalStock {
  symbol: string;
  name: string;
  sources: ('portfolio' | 'watchlist')[];
  price: number | null;
  previousClose: number | null;
  changePercent: number | null;
  currency: string;
  source: string | null;
  note: string | null;
  news: NewsletterNewsItem[];
}

export interface NewsletterPersonal {
  scope: 'personal' | 'general';
  symbols: NewsletterPersonalStock[];
  portfolioCount: number;
  watchlistCount: number;
  totalFound: number;
  note: string | null;
}

export interface NewsletterMarket {
  date: string;
  dateLabel: string;
  mode: 'daily' | 'extra';
  summary: string;
  indices: NewsletterIndexMove[];
  sectors: NewsletterSectorMove[];
  gainers: NewsletterMover[];
  losers: NewsletterMover[];
  moverMinPercent: number;
  scan: { scanned: number; universeSize: number; advancers: number; decliners: number };
  news: NewsletterNewsItem[];
  notes: string[];
  missing: string[];
  sources: string[];
}

export interface NewsletterIssue {
  id: string;
  kind: NewsletterKind;
  date: string;
  dateLabel: string;
  createdAt: number;
  title: string;
  asOfLabel: string;
  market: NewsletterMarket;
  personal: NewsletterPersonal;
  disclaimer: string;
}

export interface NewsletterIssueSummary {
  id: string;
  kind: NewsletterKind;
  date: string;
  dateLabel: string;
  title: string;
  createdAt: number;
  scope: 'personal' | 'general';
  symbolCount: number;
}

export interface NewsletterExtraState {
  usedToday: boolean;
  todayDate: string;
  availableAt: number;
  availableLabel: string;
  createdIssueId: string | null;
  createdAt: number | null;
  createdLabel: string | null;
}

export interface NewsletterState {
  todayDate: string;
  latestDailyId: string;
  dailyDate: string;
  dailyIsToday: boolean;
  newestIssueId: string | null;
  latest: NewsletterIssue | null;
  latestDaily: NewsletterIssue | null;
  issues: NewsletterIssueSummary[];
  extra: NewsletterExtraState;
  email: { enabled: boolean; note: string };
  refreshMs: number;
  serverTime: number;
  createdIssueId?: string;
}
