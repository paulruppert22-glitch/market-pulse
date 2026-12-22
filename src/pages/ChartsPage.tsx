import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  CandlestickChart,
  ExternalLink,
  Info,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  WifiOff,
  X,
} from 'lucide-react';
import { apiGet, errorMessage } from '../api';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { CandleChart } from '../components/CandleChart';
import { fmtChangeAmount, fmtPercent, fmtPrice, toneClass } from '../format';
import { useChartFullscreen } from '../hooks';
import { useWatchlists } from '../WatchlistContext';
import type { CandleTimeframe, CandlesResponse, LatestCandleResponse, SearchResult } from '../types';

const TIMEFRAMES: { key: CandleTimeframe; label: string; hint: string }[] = [
  { key: '1d', label: '1D', hint: '1 day, 5-minute candles' },
  { key: '1w', label: '1W', hint: '1 week, 30-minute candles' },
  { key: '1m', label: '1M', hint: '1 month, daily candles' },
  { key: '5m', label: '5m', hint: '5-minute candles over 5 days' },
  { key: '15m', label: '15m', hint: '15-minute candles over 5 days' },
  { key: '1h', label: '1h', hint: '1-hour candles over recent days' },
  { key: '1min', label: '1min', hint: '1-minute candles for recent trading' },
  { key: '10s', label: '10s', hint: '10-second candles built from 1-minute bars' },
];

// Which timeframes use the small last-candle refresh instead of reloading the full series.
const TAIL_REFRESH_MS: Partial<Record<CandleTimeframe, number>> = { '10s': 3000, '1min': 5000 };
const MAX_CLIENT_CANDLES = 300;

const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.\-=^]{0,18}$/;

function cleanSymbol(value: string | undefined): string {
  const symbol = (value || '').trim().toUpperCase();
  return SYMBOL_PATTERN.test(symbol) ? symbol : '';
}

function intervalLabel(interval: string): string {
  if (interval === '10s') return '10-second candles';
  if (interval === '1m') return '1-minute candles';
  if (interval === '1d') return 'Daily candles';
  if (interval === '60m' || interval === '1h') return '1-hour candles';
  if (interval === '30m') return '30-minute candles';
  if (interval === '15m') return '15-minute candles';
  if (interval === '5m') return '5-minute candles';
  return `${interval} candles`;
}

export default function ChartsPage() {
  const { symbol: routeParam } = useParams();
  const navigate = useNavigate();
  const { selected } = useWatchlists();
  const routeSymbol = cleanSymbol(routeParam);
  const activeSymbol = routeSymbol || cleanSymbol(selected?.symbols[0]) || 'AAPL';

  const [timeframe, setTimeframe] = useState<CandleTimeframe>('1d');
  const [data, setData] = useState<CandlesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const dataRef = useRef<CandlesResponse | null>(null);
  const seriesKeyRef = useRef('');
  const {
    ref: chartRef,
    active: chartFullscreen,
    enter: enterFullscreen,
    exit: exitFullscreen,
  } = useChartFullscreen<HTMLElement>();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchSeqRef = useRef(0);

  const pickSymbol = useCallback(
    (raw: string) => {
      const next = cleanSymbol(raw);
      if (!next) return;
      setQuery('');
      setResults([]);
      setSearchError(null);
      setSearchOpen(false);
      if (next !== routeSymbol) navigate(`/charts/${encodeURIComponent(next)}`);
    },
    [navigate, routeSymbol]
  );

  // Search any symbol or company and open its chart directly. Nothing is added to a watchlist.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      setSearchError(null);
      return undefined;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const seq = ++searchSeqRef.current;
      try {
        const response = await apiGet<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`);
        if (cancelled || seq !== searchSeqRef.current) return;
        setResults(response.results || []);
        setSearchError(null);
      } catch (err) {
        if (cancelled || seq !== searchSeqRef.current) return;
        setResults([]);
        setSearchError(errorMessage(err));
      } finally {
        if (!cancelled && seq === searchSeqRef.current) setSearching(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    let cancelled = false;
    const key = `${activeSymbol}|${timeframe}`;
    const tailMs = TAIL_REFRESH_MS[timeframe];
    if (seriesKeyRef.current !== key) {
      seriesKeyRef.current = key;
      dataRef.current = null;
      setData(null);
      setError(null);
      setLoading(true);
    }

    const load = async (silent: boolean) => {
      try {
        const next = await apiGet<CandlesResponse>(
          `/api/stocks/${encodeURIComponent(activeSymbol)}/candles?timeframe=${encodeURIComponent(timeframe)}`
        );
        if (cancelled) return;
        dataRef.current = next;
        setData(next);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        if (!silent || !dataRef.current) setError(errorMessage(err));
      } finally {
        if (!cancelled) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };

    // Fast charts (10s and 1min) keep the series in place and only merge the latest candle every few seconds.
    const applyTail = (next: LatestCandleResponse) => {
      if (!next.candle || !Number.isFinite(next.candle.t)) return;
      setData((current) => {
        if (!current || current.symbol !== activeSymbol || current.timeframe !== timeframe) return current;
        const list = current.candles;
        if (!list.length) return current;
        const last = list[list.length - 1];
        const candle = next.candle as LatestCandleResponse['candle'] & { t: number };
        if (candle.t < last.t) return current;
        const livePrice = Number.isFinite(next.last) ? next.last : current.last;
        const prevClose =
          Number.isFinite(next.previousClose) && next.previousClose > 0 ? next.previousClose : current.previousClose;
        if (candle.t === last.t) {
          const same =
            candle.o === last.o && candle.h === last.h && candle.l === last.l && candle.c === last.c && candle.v === last.v;
          if (same && livePrice === current.last && prevClose === current.previousClose) return current;
          return { ...current, candles: [...list.slice(0, -1), candle], last: livePrice, previousClose: prevClose };
        }
        if (!Number.isFinite(candle.c)) return current;
        return {
          ...current,
          candles: [...list, candle].slice(-MAX_CLIENT_CANDLES),
          last: livePrice,
          previousClose: prevClose,
        };
      });
    };

    const loadTail = async () => {
      if (document.hidden) return;
      try {
        const next = await apiGet<LatestCandleResponse>(
          `/api/stocks/${encodeURIComponent(activeSymbol)}/candles/latest?timeframe=${encodeURIComponent(timeframe)}`
        );
        if (cancelled) return;
        applyTail(next);
      } catch {
        // Keep the chart as it is. The next tick tries again and the slow full reload still runs.
      }
    };

    void load(false);
    const fullEvery = tailMs || timeframe === '1m' ? 60000 : 15000;
    const fullTimer = window.setInterval(() => {
      if (!document.hidden) void load(true);
    }, fullEvery);
    const tailTimer = tailMs
      ? window.setInterval(() => {
          void loadTail();
        }, tailMs)
      : 0;
    const onVisible = () => {
      if (!document.hidden) {
        void load(true);
        if (tailMs) void loadTail();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(fullTimer);
      if (tailTimer) window.clearInterval(tailTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [activeSymbol, timeframe, reloadKey]);

  const candles = data?.candles || [];
  const change = data ? data.last - data.previousClose : null;
  const changePercent =
    data && data.previousClose > 0 ? ((data.last - data.previousClose) / data.previousClose) * 100 : null;
  const fallbackDaily = Boolean(data && !data.intraday && timeframe !== '1m');
  const note =
    data?.note ||
    (fallbackDaily ? 'Intraday data is not available for this symbol. Showing daily candles instead.' : null);

  const trimmed = query.trim();
  const directSymbol = SYMBOL_PATTERN.test(trimmed.toUpperCase()) ? trimmed.toUpperCase() : '';
  const showPanel = searchOpen && trimmed.length > 0;
  const showDirectRow = Boolean(directSymbol) && !results.some((item) => item.symbol.toUpperCase() === directSymbol);

  const submitSearch = () => {
    if (results.length > 0) pickSymbol(results[0].symbol);
    else if (directSymbol) pickSymbol(directSymbol);
  };

  const refreshChart = () => {
    if (refreshing || loading) return;
    setRefreshing(true);
    setReloadKey((value) => value + 1);
  };

  return (
    <div className="page charts-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">CHARTS</p>
          <h1>Charts</h1>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={refreshChart}
            disabled={refreshing || loading}
            aria-label="Refresh chart"
            title="Refresh chart"
          >
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
          </button>
          <Link
            to={`/stock/${encodeURIComponent(activeSymbol)}`}
            className="btn btn-secondary btn-sm"
            title={`Open the ${activeSymbol} stock page`}
          >
            <ExternalLink size={14} /> Stock page
          </Link>
        </div>
      </section>

      <p className="page-lead">
        Candlesticks, volume and drawing tools for any symbol. Open any stock or chart directly. Searching or viewing a
        chart never adds it to your watchlist.
      </p>

      <div className="chart-search-wrap">
        <div className="search-field chart-search-field">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => {
              window.setTimeout(() => setSearchOpen(false), 140);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submitSearch();
              } else if (event.key === 'Escape') {
                setQuery('');
                setSearchOpen(false);
              }
            }}
            placeholder="Search any symbol or company, e.g. NBIS"
            aria-label="Search symbols for a chart"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="search-clear"
              onClick={() => {
                setQuery('');
                setResults([]);
                setSearchError(null);
              }}
              aria-label="Clear symbol search"
            >
              <X size={15} />
            </button>
          )}
        </div>

        {showPanel && (
          <div className="chart-search-panel" role="listbox" aria-label="Chart search results">
            {searching && results.length === 0 && (
              <div className="search-loading">
                <Loader2 size={16} className="spin" />
                <span>Searching markets…</span>
              </div>
            )}
            {!searching && searchError && results.length === 0 && <div className="search-empty">{searchError}</div>}
            {results.map((item) => (
              <button
                key={`${item.symbol}-${item.exchange}-${item.type}`}
                type="button"
                role="option"
                aria-selected={false}
                className="chart-search-row"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickSymbol(item.symbol)}
              >
                <span className="search-row-symbol">
                  <strong>{item.symbol}</strong>
                  <span>{item.name}</span>
                </span>
                <span className="search-row-meta">
                  {item.typeLabel}
                  {item.exchange ? ` · ${item.exchange}` : ''}
                </span>
              </button>
            ))}
            {showDirectRow && (
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="chart-search-row direct"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickSymbol(directSymbol)}
              >
                <span className="search-row-symbol">
                  <strong>{directSymbol}</strong>
                  <span>Open this symbol on the chart</span>
                </span>
                <CandlestickChart size={18} aria-hidden="true" />
              </button>
            )}
            {!searching && !searchError && results.length === 0 && !directSymbol && (
              <div className="search-empty">No matches for “{trimmed}”. Try a company name or ticker symbol.</div>
            )}
            {results.length > 0 && (
              <p className="chart-search-note">Tap a result to open its chart. Nothing is added to your watchlist.</p>
            )}
          </div>
        )}
      </div>

      <section
        ref={chartRef}
        className={`card chart-viewer ${chartFullscreen ? 'is-chart-fullscreen' : ''}`}
        aria-label={`${activeSymbol} chart`}
      >
        <div className="chart-viewer-head">
          <div className="chart-viewer-title">
            <div className="chart-viewer-symbol-line">
              <h2>{activeSymbol}</h2>
              {data && (
                <span
                  className={`meta-chip ${
                    data.resampled ? 'resampled-chip' : data.intraday ? 'intraday-chip' : 'daily-chip'
                  }`}
                >
                  {data.resampled ? 'Resampled' : data.intraday ? 'Intraday' : 'Daily'}
                </span>
              )}
            </div>
            <p className="chart-viewer-name">{data?.name || 'Loading symbol…'}</p>
            {data && (
              <p className="chart-viewer-meta">
                {intervalLabel(data.interval)} · {data.source}
              </p>
            )}
          </div>
          <div className="chart-viewer-side">
            <div className="chart-viewer-quote">
              <strong>{fmtPrice(data?.last, data?.currency || 'USD')}</strong>
              {change !== null && (
                <span className={`chart-viewer-change ${toneClass(change)}`}>
                  {fmtChangeAmount(change, data?.currency || 'USD')} ({fmtPercent(changePercent)})
                </span>
              )}
            </div>
            <button
              type="button"
              className="chart-fs-btn"
              onClick={chartFullscreen ? exitFullscreen : enterFullscreen}
              disabled={!chartFullscreen && (!data || candles.length === 0)}
              aria-label={chartFullscreen ? 'Exit fullscreen chart' : 'Fullscreen chart'}
              title={chartFullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen chart'}
            >
              {chartFullscreen ? (
                <Minimize2 size={15} aria-hidden="true" />
              ) : (
                <Maximize2 size={15} aria-hidden="true" />
              )}
              <span>{chartFullscreen ? 'Exit' : 'Fullscreen'}</span>
            </button>
          </div>
        </div>

        <div className="range-tabs chart-tf-tabs" role="tablist" aria-label="Chart timeframe">
          {TIMEFRAMES.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={timeframe === item.key}
              className={`range-tab ${timeframe === item.key ? 'active' : ''}`}
              onClick={() => setTimeframe(item.key)}
              title={item.hint}
            >
              {item.label}
            </button>
          ))}
        </div>

        {data && note && (
          <div className="chart-note" role="status">
            <Info size={14} aria-hidden="true" />
            <span>{note}</span>
          </div>
        )}

        {loading && !data ? (
          <div className="candle-skeleton skeleton" aria-label="Loading chart" />
        ) : error && !data ? (
          <div className="chart-error">
            <WifiOff size={20} />
            <p>{error}</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={refreshChart}>
              <RefreshCw size={14} /> Retry chart
            </button>
          </div>
        ) : data && candles.length > 0 ? (
          <CandleChart key={`${activeSymbol}:${timeframe}`} data={data} timeframe={timeframe} />
        ) : data ? (
          <div className="chart-empty">No candle data is available for this timeframe.</div>
        ) : null}
      </section>

      <p className="page-footnote">
        Candles come from Yahoo Finance, with CNBC as a backup. When intraday candles are not available, daily candles
        are shown with a note. The 10s chart is built from recent 1-minute bars (or 5-minute bars when 1-minute data is
        missing), not from native 10-second data. Charts keep the latest 300 candles; 10s and 1min refresh only the last
        candle every few seconds. Drawings are saved only in this browser for each symbol. For information only — not
        financial advice.
      </p>
    </div>
  );
}
