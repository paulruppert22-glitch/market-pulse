import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  BellPlus,
  CalendarRange,
  CandlestickChart,
  ChevronDown,
  ChevronLeft,
  Gauge,
  Info,
  Loader2,
  Maximize2,
  Minimize2,
  PieChart,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Target,
  TrendingUp,
  Wallet,
  WifiOff,
} from 'lucide-react';
import { ApiError, apiGet, apiSend, errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { AlertModal } from '../components/AlertModal';
import { AccountButton, AlertsBell } from '../components/Brand';
import { NewsCard } from '../components/NewsCard';
import { PriceChart } from '../components/PriceChart';
import { ScoreRing } from '../components/ScoreRing';
import { SignalBadge } from '../components/SignalBadge';
import {
  fmtChangeAmount,
  fmtChartTooltip,
  fmtClock,
  fmtCompact,
  fmtNumber,
  fmtPercent,
  fmtPrice,
  fmtQuantity,
  fmtShortTime,
  fmtTimeAgo,
  isNumber,
  toneClass,
} from '../format';
import { useChartFullscreen } from '../hooks';
import { toast } from '../toast';
import { useWatchlists } from '../WatchlistContext';
import type {
  Analysis,
  ChartResponse,
  NewsItem,
  NewsResponse,
  Overview,
  PortfolioOverviewResponse,
  PortfolioPosition,
  Signal,
  WatchlistItem,
} from '../types';

const RANGES = [
  { key: '1d', label: '1D' },
  { key: '5d', label: '5D' },
  { key: '1m', label: '1M' },
  { key: '6m', label: '6M' },
  { key: '1y', label: '1Y' },
] as const;

type RangeKey = (typeof RANGES)[number]['key'];

const RANGE_WORDS: Record<RangeKey, string> = {
  '1d': 'today',
  '5d': 'over 5 days',
  '1m': 'over 1 month',
  '6m': 'over 6 months',
  '1y': 'over 1 year',
};

function marketStateClass(state: string): string {
  if (/open/i.test(state) || state === '24/7') return 'is-open';
  if (/pre-market|after hours/i.test(state)) return 'is-extended';
  return 'is-closed';
}

function reasonIcon(category: string) {
  const key = category.toLowerCase();
  if (key.includes('trend')) return TrendingUp;
  if (key.includes('volume')) return BarChart3;
  if (key.includes('volatility')) return Activity;
  if (key.includes('support')) return Target;
  if (key.includes('52')) return CalendarRange;
  return Gauge;
}

export default function StockPage() {
  const { symbol: rawSymbol } = useParams();
  const symbol = (rawSymbol || '').toUpperCase();
  return <StockPageContent key={symbol} symbol={symbol} />;
}

function StockPageContent({ symbol }: { symbol: string }) {
  const [searchParams] = useSearchParams();
  const focusAnalysis = searchParams.get('focus') === 'analysis';
  const { streamerMode } = useAuth();
  const { selectedId, selected, syncWatchlists } = useWatchlists();

  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [position, setPosition] = useState<PortfolioPosition | null>(null);
  const [positionOpen, setPositionOpen] = useState(true);

  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(true);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const [news, setNews] = useState<NewsItem[] | null>(null);
  const [newsLoading, setNewsLoading] = useState(true);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [showAllNews, setShowAllNews] = useState(false);

  const [range, setRange] = useState<RangeKey>('1d');
  const [chart, setChart] = useState<ChartResponse | null>(null);
  const [chartLoading, setChartLoading] = useState(true);
  const [chartError, setChartError] = useState<string | null>(null);
  const [chartRetry, setChartRetry] = useState(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const [alertOpen, setAlertOpen] = useState(false);
  const [addingWatchlist, setAddingWatchlist] = useState(false);

  const overviewRef = useRef<Overview | null>(null);
  const analysisRefData = useRef<Analysis | null>(null);
  const newsRefData = useRef<NewsItem[] | null>(null);
  const overviewInFlight = useRef(false);
  const positionInFlight = useRef(false);
  const analysisInFlight = useRef(false);
  const newsInFlight = useRef(false);
  const analysisSectionRef = useRef<HTMLElement | null>(null);
  const scrolledForFocus = useRef(false);
  const {
    ref: chartCardRef,
    active: chartFullscreen,
    enter: enterChartFullscreen,
    exit: exitChartFullscreen,
  } = useChartFullscreen<HTMLElement>();

  const { marketCap, peRatio, peBasis, avgVolume30 } = overview || ({} as Partial<Overview>);

  // ----- Live quote, polled every 5 seconds -----
  const loadOverview = useCallback(async () => {
    if (!symbol || overviewInFlight.current) return;
    overviewInFlight.current = true;
    try {
      const query = selectedId ? `?watchlistId=${encodeURIComponent(selectedId)}` : '';
      const next = await apiGet<Overview>(`/api/stocks/${encodeURIComponent(symbol)}/overview${query}`);
      overviewRef.current = next;
      setOverview(next);
      setOverviewError(null);
      setLiveError(null);
    } catch (err) {
      const message = errorMessage(err);
      if (overviewRef.current) setLiveError(message);
      else setOverviewError(message);
    } finally {
      overviewInFlight.current = false;
      setOverviewLoading(false);
    }
  }, [symbol, selectedId]);

  useEffect(() => {
    void loadOverview();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadOverview();
    }, 5000);
    const onVisible = () => {
      if (!document.hidden) void loadOverview();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadOverview]);

  // ----- Your position in this stock (same overview data as the Portfolio tab) -----
  const loadPosition = useCallback(async () => {
    if (!symbol || positionInFlight.current || streamerMode) return;
    positionInFlight.current = true;
    try {
      const data = await apiGet<PortfolioOverviewResponse>('/api/portfolio/overview');
      const found = (data.positions || []).find((item) => item.symbol === symbol) || null;
      setPosition(found);
    } catch (err) {
      // Signed out or no access: show nothing. On a short network error keep the last box.
      if (err instanceof ApiError && err.status === 401) setPosition(null);
    } finally {
      positionInFlight.current = false;
    }
  }, [symbol, streamerMode]);

  useEffect(() => {
    setPosition(null);
    setPositionOpen(true);
    if (streamerMode) return undefined;
    void loadPosition();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadPosition();
    }, 5000);
    const onVisible = () => {
      if (!document.hidden) void loadPosition();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [loadPosition, streamerMode]);

  // ----- Analysis, refreshed every 30 seconds -----
  const loadAnalysis = useCallback(async () => {
    if (!symbol || analysisInFlight.current) return;
    analysisInFlight.current = true;
    try {
      const next = await apiGet<Analysis>(`/api/stocks/${encodeURIComponent(symbol)}/analysis`);
      analysisRefData.current = next;
      setAnalysis(next);
      setAnalysisError(null);
    } catch (err) {
      if (!analysisRefData.current) setAnalysisError(errorMessage(err));
    } finally {
      analysisInFlight.current = false;
      setAnalysisLoading(false);
    }
  }, [symbol]);

  useEffect(() => {
    void loadAnalysis();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadAnalysis();
    }, 30000);
    const onVisible = () => {
      if (!document.hidden) void loadAnalysis();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadAnalysis]);

  // ----- Per-stock news -----
  const loadNews = useCallback(async () => {
    if (!symbol || newsInFlight.current) return;
    newsInFlight.current = true;
    try {
      const response = await apiGet<NewsResponse>(`/api/news?symbol=${encodeURIComponent(symbol)}`);
      newsRefData.current = response.items;
      setNews(response.items);
      setNewsError(null);
    } catch (err) {
      if (!newsRefData.current) setNewsError(errorMessage(err));
    } finally {
      newsInFlight.current = false;
      setNewsLoading(false);
    }
  }, [symbol]);

  useEffect(() => {
    void loadNews();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadNews();
    }, 120000);
    const onVisible = () => {
      if (!document.hidden) void loadNews();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadNews]);

  // ----- Chart for the selected range -----
  useEffect(() => {
    if (!symbol) return undefined;
    let cancelled = false;
    setHoverIndex(null);
    setChart(null);
    setChartError(null);
    setChartLoading(true);

    const loadChart = async (silent: boolean) => {
      try {
        const next = await apiGet<ChartResponse>(
          `/api/stocks/${encodeURIComponent(symbol)}/chart?range=${encodeURIComponent(range)}`
        );
        if (cancelled) return;
        setChart(next);
        setChartError(null);
      } catch (err) {
        if (cancelled) return;
        if (!silent) setChartError(errorMessage(err));
      } finally {
        if (!cancelled) setChartLoading(false);
      }
    };

    void loadChart(false);
    const timer = window.setInterval(
      () => {
        if (!document.hidden) void loadChart(true);
      },
      range === '1d' ? 5000 : 60000
    );
    const onVisible = () => {
      if (!document.hidden) void loadChart(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [symbol, range, chartRetry]);

  // Jump to the analysis section when opened from an analysis card.
  useEffect(() => {
    if (!focusAnalysis || !analysis || scrolledForFocus.current) return undefined;
    scrolledForFocus.current = true;
    const timer = window.setTimeout(() => {
      analysisSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [focusAnalysis, analysis]);

  const handleAddWatchlist = async () => {
    if (addingWatchlist) return;
    if (!selectedId) {
      toast('Choose a watchlist on the Watchlist page first.', 'error');
      return;
    }
    setAddingWatchlist(true);
    try {
      const response = await apiSend<{
        added: boolean;
        alreadyExists?: boolean;
        watchlists?: WatchlistItem[];
      }>(`/api/watchlists/${encodeURIComponent(selectedId)}/symbols`, 'POST', { symbol });
      if (response.watchlists) syncWatchlists(response.watchlists);
      setOverview((previous) => (previous ? { ...previous, inWatchlist: true } : previous));
      overviewRef.current = overviewRef.current ? { ...overviewRef.current, inWatchlist: true } : overviewRef.current;
      const listName = selected?.name || 'watchlist';
      toast(
        response.added ? `${symbol} added to ${listName}` : `${symbol} is already in ${listName}`,
        response.added ? 'success' : 'info'
      );
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setAddingWatchlist(false);
    }
  };

  const alertSymbols = useMemo(() => [symbol], [symbol]);

  // ----- Chart summary values, including the hovered chart point -----
  const chartPoints = chart?.points || [];
  const rangeBase = chart ? (range === '1d' ? chart.previousClose : chartPoints[0]?.c ?? chart.previousClose) : null;
  const liveRangeChangePct =
    chart && isNumber(rangeBase) && rangeBase !== 0 ? ((chart.last - rangeBase) / rangeBase) * 100 : null;
  const safeHoverIndex =
    hoverIndex != null && chartPoints.length ? Math.max(0, Math.min(chartPoints.length - 1, hoverIndex)) : null;
  const hoverPoint = safeHoverIndex != null ? chartPoints[safeHoverIndex] : null;
  const hoverChange = hoverPoint && isNumber(rangeBase) ? hoverPoint.c - rangeBase : null;
  const hoverChangePct =
    hoverPoint && isNumber(rangeBase) && rangeBase !== 0 ? ((hoverPoint.c - rangeBase) / rangeBase) * 100 : null;
  const chartHovering = hoverPoint != null;
  const topPrice = hoverPoint ? hoverPoint.c : overview?.price;
  const topChange = hoverPoint ? hoverChange : overview?.change;
  const topChangePct = hoverPoint ? hoverChangePct : overview?.changePercent;
  const topChangeLabel = hoverPoint ? RANGE_WORDS[range] : 'today';
  const chartChangePct = hoverPoint ? hoverChangePct : liveRangeChangePct;
  const chartHigh = chartPoints.length ? Math.max(...chartPoints.map((point) => point.c)) : null;
  const chartLow = chartPoints.length ? Math.min(...chartPoints.map((point) => point.c)) : null;

  const heroStateClass = overview ? marketStateClass(overview.marketState) : 'is-closed';
  const currency = overview?.currency || 'USD';
  const inSelectedList = selected ? selected.symbols.includes(symbol) : Boolean(overview?.inWatchlist);
  const positionTone = position && position.priceAvailable ? toneClass(position.profitLoss) : 'flat';
  const positionTodayTone = position ? toneClass(position.todayChange) : 'flat';
  const singlePositionUnit = position ? Math.abs(position.quantity - 1) < 1e-9 : false;
  const positionUnit = symbol.endsWith('-USD')
    ? singlePositionUnit
      ? 'coin'
      : 'coins'
    : singlePositionUnit
      ? 'share'
      : 'shares';

  return (
    <div className="page stock-page">
      <div className="detail-topbar">
        <Link to="/" className="back-link" aria-label="Back to watchlist">
          <ChevronLeft size={20} />
          <span>Watchlist</span>
        </Link>
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </div>

      {overviewLoading && !overview ? (
        <div className="detail-skeleton">
          <div className="skeleton skeleton-line w-30 tall" />
          <div className="skeleton skeleton-line w-60" />
          <div className="skeleton skeleton-line w-50 huge" />
          <div className="skeleton skeleton-line w-40" />
          <div className="skeleton skeleton-block" />
          <div className="skeleton skeleton-block short" />
        </div>
      ) : overviewError && !overview ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>Could not load {symbol || 'this ticker'}</h2>
          <p>{overviewError}</p>
          <div className="state-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setOverviewError(null);
                setOverviewLoading(true);
                void loadOverview();
              }}
            >
              <RefreshCw size={16} /> Try again
            </button>
            <Link to="/" className="btn btn-secondary">
              Back to watchlist
            </Link>
          </div>
        </div>
      ) : overview ? (
        <>
          {liveError && (
            <div className="status-banner warning" role="status">
              <WifiOff size={15} />
              <span>Live price updates paused. {liveError}</span>
              <button type="button" className="text-btn" onClick={() => void loadOverview()}>
                Retry
              </button>
            </div>
          )}

          <header className="detail-hero">
            <div className="detail-title-row">
              <div>
                <div className="detail-symbol-line">
                  <h1>{overview.symbol}</h1>
                  <span className={`market-state-chip ${heroStateClass}`}>
                    <i aria-hidden="true" />
                    {overview.marketState}
                  </span>
                </div>
                <p className="detail-name">{overview.name}</p>
                <p className="detail-exchange">
                  {overview.exchange || 'Market data'} · {overview.currency}
                  {overview.instrumentType === 'CRYPTOCURRENCY' ? ' · Crypto' : ''}
                </p>
              </div>
            </div>

            <div className='detail-price-row'>
              <div className='detail-price'>{fmtPrice(topPrice, currency)}</div>
              <div className={`detail-change ${toneClass(topChangePct)}`}>
                <span className='detail-change-amount'>{fmtChangeAmount(topChange, currency)}</span>
                <span className={`change-pill ${toneClass(topChangePct)}`}>
                  {fmtPercent(topChangePct)}
                </span>
                <span className='detail-change-label'>{topChangeLabel}</span>
              </div>
            </div>
            <p className={`detail-asof ${chartHovering ? 'is-chart-point' : ''}`}>
              {chartHovering && hoverPoint ? (
                <>
                  <span className='chart-point-dot' aria-hidden='true' /> At {fmtChartTooltip(hoverPoint.t, range)} · chart price
                </>
              ) : (
                <>
                  <span className='live-dot' aria-hidden='true' /> As of {fmtShortTime(overview.marketTime * 1000)} ·{' '}
                  {overview.source} · updates every 5s
                </>
              )}
            </p>

            <div className="detail-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setAlertOpen(true)}>
                <BellPlus size={16} /> Set alert
              </button>
              <Link
                to={`/charts/${encodeURIComponent(symbol)}`}
                className="btn btn-secondary btn-sm"
                title={`Open the full chart for ${symbol}`}
              >
                <CandlestickChart size={15} /> Open chart
              </Link>
              <Link
                to={`/portfolio?add=${encodeURIComponent(symbol)}`}
                className="btn btn-secondary btn-sm"
                title={`Add ${symbol} to your portfolio`}
              >
                <PieChart size={15} /> Add to portfolio
              </Link>
              {!inSelectedList && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleAddWatchlist()}
                  disabled={addingWatchlist || !selectedId}
                  title={selected ? `Add to ${selected.name}` : 'Add to watchlist'}
                >
                  {addingWatchlist ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
                  {addingWatchlist ? (
                    'Adding…'
                  ) : selected ? (
                    <>
                      Add to <span className="add-list-name">{selected.name}</span>
                    </>
                  ) : (
                    'Add to watchlist'
                  )}
                </button>
              )}
            </div>
          </header>

          {position && !streamerMode && (
            <section className="card position-card" aria-label="Your position">
              <button
                type="button"
                className="position-head"
                onClick={() => setPositionOpen((value) => !value)}
                aria-expanded={positionOpen}
                aria-controls="position-details"
              >
                <span className="position-head-main">
                  <span className="position-kicker">
                    <Wallet size={13} aria-hidden="true" /> Your position
                  </span>
                  <span className="position-sub">
                    <strong>
                      {fmtQuantity(position.quantity)} {positionUnit}
                    </strong>
                    {position.lots > 1 ? ` in ${position.lots} lots` : ''}
                    {position.priceAvailable && position.currentValue !== null
                      ? ` · worth ${fmtPrice(position.currentValue, position.currency)}`
                      : ''}
                  </span>
                </span>
                <span className="position-head-side">
                  {position.priceAvailable && position.profitLoss !== null ? (
                    <span className={`position-head-pnl ${positionTone}`}>
                      {fmtChangeAmount(position.profitLoss, position.currency)}
                      <em>{fmtPercent(position.profitLossPercent)}</em>
                    </span>
                  ) : (
                    <span className="position-head-pnl flat">No price right now</span>
                  )}
                  <ChevronDown
                    size={16}
                    className={`position-chevron ${positionOpen ? 'is-open' : ''}`}
                    aria-hidden="true"
                  />
                </span>
              </button>

              {positionOpen && (
                <div className="position-body" id="position-details">
                  {position.priceAvailable ? (
                    <div className="position-grid">
                      <div className="position-item">
                        <span>Avg buy price</span>
                        <strong>{fmtPrice(position.avgBuyPrice, position.currency)}</strong>
                      </div>
                      <div className="position-item">
                        <span>Invested</span>
                        <strong>{fmtPrice(position.invested, position.currency)}</strong>
                      </div>
                      <div className="position-item">
                        <span>Current value</span>
                        <strong>{fmtPrice(position.currentValue, position.currency)}</strong>
                      </div>
                      <div className="position-item position-item-wide">
                        <span>Profit / loss</span>
                        <strong className={positionTone}>
                          {fmtChangeAmount(position.profitLoss, position.currency)}
                          <em>{fmtPercent(position.profitLossPercent)}</em>
                        </strong>
                      </div>
                      {position.todayChange !== null && position.todayChangePercent !== null && (
                        <div className="position-item position-item-wide">
                          <span>Today</span>
                          <strong className={positionTodayTone}>
                            {fmtChangeAmount(position.todayChange, position.currency)}
                            <em>{fmtPercent(position.todayChangePercent)}</em>
                          </strong>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="position-grid">
                        <div className="position-item">
                          <span>Avg buy price</span>
                          <strong>{fmtPrice(position.avgBuyPrice, position.currency)}</strong>
                        </div>
                        <div className="position-item position-item-wide">
                          <span>Invested</span>
                          <strong>{fmtPrice(position.invested, position.currency)}</strong>
                        </div>
                      </div>
                      <p className="position-note">
                        No price right now. This position is left out of live values. Your shares and buy price are
                        kept.
                      </p>
                    </>
                  )}
                </div>
              )}
            </section>
          )}

          <div className="detail-grid">
            {/* ---------- Price chart ---------- */}
            <section
              ref={chartCardRef}
              className={`card chart-card ${chartFullscreen ? 'is-chart-fullscreen' : ''}`}
              aria-label="Price chart"
            >
              {chartFullscreen && (
                <div className="stock-chart-fs-head">
                  <div className="stock-chart-fs-title">
                    <strong>{overview.symbol}</strong>
                    <span>{overview.name}</span>
                  </div>
                  <div className="stock-chart-fs-quote">
                    <strong>{fmtPrice(topPrice, currency)}</strong>
                    <span className={toneClass(topChangePct)}>
                      {fmtChangeAmount(topChange, currency)} ({fmtPercent(topChangePct)})
                    </span>
                  </div>
                  <button
                    type="button"
                    className="chart-fs-btn"
                    onClick={exitChartFullscreen}
                    aria-label="Exit fullscreen chart"
                    title="Exit fullscreen (Esc)"
                  >
                    <Minimize2 size={15} aria-hidden="true" />
                    <span>Exit</span>
                  </button>
                </div>
              )}
              <div className="chart-head">
                <div className="chart-title-block">
                  <p className="section-kicker">PRICE CHART</p>
                  <div className="chart-performance">
                    <strong className={toneClass(chartChangePct)}>{fmtPercent(chartChangePct)}</strong>
                    <span>{RANGE_WORDS[range]}</span>
                  </div>
                </div>
                <div className="range-tabs" role="tablist" aria-label="Chart time range">
                  {RANGES.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="tab"
                      aria-selected={range === item.key}
                      className={`range-tab ${range === item.key ? 'active' : ''}`}
                      onClick={() => {
                        setHoverIndex(null);
                        setRange(item.key);
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                {!chartFullscreen && (
                  <button
                    type="button"
                    className="chart-fs-btn"
                    onClick={enterChartFullscreen}
                    disabled={!chart}
                    aria-label="Fullscreen chart"
                    title="Fullscreen chart"
                  >
                    <Maximize2 size={15} aria-hidden="true" />
                    <span>Fullscreen</span>
                  </button>
                )}
              </div>

              {chartLoading && !chart ? (
                <div className="chart-skeleton skeleton" aria-label="Loading chart" />
              ) : chartError && !chart ? (
                <div className="chart-error">
                  <WifiOff size={20} />
                  <p>{chartError}</p>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setChartError(null);
                      setChartRetry((value) => value + 1);
                    }}
                  >
                    <RefreshCw size={14} /> Retry chart
                  </button>
                </div>
              ) : chart ? (
                <PriceChart
                  points={chart.points}
                  range={range}
                  previousClose={chart.previousClose}
                  positive={liveRangeChangePct == null ? true : liveRangeChangePct >= 0}
                  currency={currency}
                  hoverIndex={safeHoverIndex}
                  onHoverIndexChange={setHoverIndex}
                />
              ) : null}

              {chart && (
                <div className="chart-foot">
                  <span>
                    Period high <strong>{fmtPrice(chartHigh, currency)}</strong>
                  </span>
                  <span>
                    Period low <strong>{fmtPrice(chartLow, currency)}</strong>
                  </span>
                  {range === '1d' && (
                    <span>
                      Prev close <strong>{fmtPrice(chart.previousClose, currency)}</strong>
                    </span>
                  )}
                </div>
              )}
            </section>

            {/* ---------- Key numbers ---------- */}
            <section className="card stats-card" aria-label="Key numbers">
              <div className="section-head">
                <h2>Key numbers</h2>
                <span className="section-kicker">TODAY &amp; 52 WEEKS</span>
              </div>
              <div className="stats-grid">
                <div className="stat-item">
                  <span className="stat-label">Open</span>
                  <span className="stat-value">{fmtPrice(overview.open, currency)}</span>
                </div>
                <div className="stat-item">
                  <span className="stat-label">Previous close</span>
                  <span className="stat-value">{fmtPrice(overview.previousClose, currency)}</span>
                </div>
                <div className="stat-item span-2">
                  <span className="stat-label">Day range</span>
                  <span className="stat-value">
                    {fmtPrice(overview.dayLow, currency)} – {fmtPrice(overview.dayHigh, currency)}
                  </span>
                </div>
                <div className="stat-item span-2">
                  <span className="stat-label">52-week range</span>
                  <span className="stat-value">
                    {fmtPrice(overview.fiftyTwoWeekLow, currency)} – {fmtPrice(overview.fiftyTwoWeekHigh, currency)}
                  </span>
                </div>
                <div className="stat-item">
                  <span className="stat-label">Volume</span>
                  <span className="stat-value">{fmtCompact(overview.volume)}</span>
                </div>
                <div className="stat-item">
                  <span className="stat-label">Avg volume (30d)</span>
                  <span className="stat-value">{fmtCompact(avgVolume30)}</span>
                </div>
                <div className="stat-item">
                  <span className="stat-label">Market cap</span>
                  <span className="stat-value">{marketCap != null ? fmtCompact(marketCap, '$') : 'N/A'}</span>
                </div>
                <div className="stat-item">
                  <span className="stat-label">P/E ratio{peBasis ? ` (${peBasis})` : ''}</span>
                  <span className="stat-value">{peRatio != null ? fmtNumber(peRatio, 1) : 'N/A'}</span>
                </div>
              </div>
              <p className="stats-note">
                Market cap uses the latest reported share count × live price (approximate), unless the data source
                reports market cap directly. P/E and share count come from Yahoo Finance fundamentals, with CNBC as a
                backup. “N/A” means the source does not report that figure for this symbol.
              </p>
            </section>

            {/* ---------- AI Analysis ---------- */}
            <section id="analysis" ref={analysisSectionRef} className="card analysis-section" aria-label="AI analysis">
              <div className="section-head analysis-section-head">
                <div className="ai-heading">
                  <span className="ai-icon">
                    <Sparkles size={16} />
                  </span>
                  <div>
                    <h2>AI Analysis</h2>
                    <p className="section-kicker">MARKET PULSE SIGNAL MODEL</p>
                  </div>
                </div>
                <span className="info-pill">
                  <Info size={13} /> Not financial advice
                </span>
              </div>

              {analysisLoading && !analysis ? (
                <div className="analysis-loading">
                  <div className="skeleton skeleton-circle" />
                  <div className="analysis-loading-copy">
                    <div className="skeleton skeleton-line w-50 tall" />
                    <div className="skeleton skeleton-line w-90" />
                    <div className="skeleton skeleton-line w-70" />
                  </div>
                </div>
              ) : analysisError && !analysis ? (
                <div className="inline-error-box">
                  <WifiOff size={18} />
                  <div>
                    <strong>Analysis is not available right now.</strong>
                    <p>{analysisError}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setAnalysisLoading(true);
                      setAnalysisError(null);
                      void loadAnalysis();
                    }}
                  >
                    <RefreshCw size={14} /> Retry
                  </button>
                </div>
              ) : analysis ? (
                <AnalysisDetail analysis={analysis} />
              ) : null}
            </section>

            {/* ---------- Per-stock news ---------- */}
            <section className="card news-section" aria-label={`${symbol} news`}>
              <div className="section-head">
                <div>
                  <h2>Latest news</h2>
                  <p className="section-kicker">FOR {symbol} · LATEST HEADLINES</p>
                </div>
                <button
                  type="button"
                  className="icon-btn subtle"
                  onClick={() => {
                    setNewsLoading(true);
                    void loadNews();
                  }}
                  aria-label="Refresh news"
                  disabled={newsLoading}
                >
                  <RefreshCw size={15} className={newsLoading ? 'spin' : ''} />
                </button>
              </div>

              {newsLoading && !news ? (
                <div className="stock-news-grid">
                  {[0, 1, 2].map((item) => (
                    <div className="news-card skeleton-card" key={item}>
                      <div className="skeleton skeleton-line w-40" />
                      <div className="skeleton skeleton-line w-90 tall" />
                      <div className="skeleton skeleton-line w-70" />
                    </div>
                  ))}
                </div>
              ) : newsError && !news ? (
                <div className="inline-error-box">
                  <WifiOff size={18} />
                  <div>
                    <strong>News is not available right now.</strong>
                    <p>{newsError}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setNewsLoading(true);
                      setNewsError(null);
                      void loadNews();
                    }}
                  >
                    <RefreshCw size={14} /> Retry
                  </button>
                </div>
              ) : news && news.length > 0 ? (
                <>
                  <div className="stock-news-grid">
                    {(showAllNews ? news : news.slice(0, 5)).map((item) => (
                      <NewsCard key={item.id} item={item} compact />
                    ))}
                  </div>
                  {news.length > 5 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-full show-more-btn"
                      onClick={() => setShowAllNews((value) => !value)}
                    >
                      {showAllNews ? 'Show fewer stories' : `Show all ${news.length} stories`}
                    </button>
                  )}
                </>
              ) : (
                <p className="inline-empty">No recent news was found for {symbol}.</p>
              )}
            </section>
          </div>

          <p className="page-footnote">
            Market data, company figures and charts come from Yahoo Finance, with CNBC as a backup. News comes from
            Yahoo Finance, CNBC, MarketWatch, Bing News and Google News. Analysis is generated from price and volume
            data only. For information only — not financial advice.
          </p>

          <AlertModal
            open={alertOpen}
            onClose={() => setAlertOpen(false)}
            symbols={alertSymbols}
            initialSymbol={symbol}
            lockSymbol
            priceHint={overview.price}
          />
        </>
      ) : null}
    </div>
  );
}

function AnalysisDetail({ analysis }: { analysis: Analysis }) {
  const ind = analysis.indicators;
  const s = (key: string) => (isNumber(ind[key]) ? (ind[key] as number) : null);
  const support = s('support');
  const resistance = s('resistance');
  const levelsText = `${support != null ? fmtPrice(support) : 'None'} / ${resistance != null ? fmtPrice(resistance) : 'None'}`;

  const indicatorItems: { label: string; value: string; wide?: boolean }[] = [
    { label: 'RSI (14)', value: isNumber(s('rsi14')) ? fmtNumber(s('rsi14'), 1) : 'N/A' },
    {
      label: 'MACD / signal',
      value: isNumber(s('macd')) && isNumber(s('macdSignal')) ? `${fmtNumber(s('macd'), 2)} / ${fmtNumber(s('macdSignal'), 2)}` : 'N/A',
    },
    {
      label: 'ATR (14)',
      value: isNumber(s('atr14')) && isNumber(s('atrPercent')) ? `${fmtPrice(s('atr14'))} (${fmtNumber(s('atrPercent'), 1)}%)` : 'N/A',
    },
    { label: 'Volume vs 50d', value: isNumber(s('volumeRatio')) ? `${fmtNumber(s('volumeRatio'), 2)}×` : 'N/A' },
    { label: '1-month return', value: fmtPercent(s('return1M')) },
    { label: '3-month return', value: fmtPercent(s('return3M')) },
    { label: '20-day average', value: fmtPrice(s('sma20')) },
    { label: '50-day average', value: fmtPrice(s('sma50')) },
    { label: '200-day average', value: fmtPrice(s('sma200')) },
    { label: 'Support / resistance', value: levelsText, wide: true },
  ];

  return (
    <div className="analysis-detail">
      <div className="analysis-overview">
        <ScoreRing score={analysis.score} signal={analysis.signal} size={112} stroke={9} />
        <div className="analysis-overview-copy">
          <div className="analysis-signal-row">
            <SignalBadge signal={analysis.signal} size="lg" />
            <span className="meta-chip">Confidence: {analysis.confidence}</span>
            <span className={`meta-chip risk-${analysis.riskLevel.toLowerCase().replace(/\s+/g, '-')}`}>
              Risk: {analysis.riskLevel}
            </span>
          </div>
          <p className="analysis-summary">{analysis.summary}</p>
          <p className="analysis-updated">Updated {fmtClock(analysis.generatedAt)} · refreshes every 30s</p>
        </div>
      </div>

      <div className="reasons-block">
        <h3 className="block-title">Why this score</h3>
        <ul className="reason-list">
          {analysis.reasons.map((reason) => {
            const Icon = reasonIcon(reason.category);
            return (
              <li className={`reason-item tone-${reason.tone}`} key={`${reason.category}-${reason.text.slice(0, 24)}`}>
                <span className="reason-icon" aria-hidden="true">
                  <Icon size={16} />
                </span>
                <div className="reason-copy">
                  <span className="reason-category">{reason.category}</span>
                  <p>{reason.text}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="indicator-panel">
        <h3 className="block-title">Indicator details</h3>
        <div className="indicator-grid">
          {indicatorItems.map((item) => (
            <div className={`indicator-item ${item.wide ? 'span-2' : ''}`} key={item.label}>
              <span className="indicator-label">{item.label}</span>
              <span className="indicator-value">{item.value}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="risk-note">
        <div className="risk-note-head">
          <ShieldAlert size={17} aria-hidden="true" />
          <strong>Risk note · {analysis.riskLevel} risk</strong>
        </div>
        <p>{analysis.riskNote}</p>
      </div>

      <div className="analysis-disclaimer">
        <Info size={15} aria-hidden="true" />
        <p>
          <strong>{analysis.disclaimer}</strong> This signal is computed automatically from price and volume history
          ({analysis.dataBars} daily bars). It does not use analyst targets, earnings forecasts, or news sentiment.
        </p>
      </div>
    </div>
  );
}
