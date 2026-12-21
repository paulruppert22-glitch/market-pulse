import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Star,
  TrendingDown,
  TrendingUp,
  WifiOff,
} from 'lucide-react';
import { apiGet, apiSend, errorMessage } from '../api';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { AddTickerSheet } from '../components/AddTickerSheet';
import { Sparkline } from '../components/Sparkline';
import { fmtClock, fmtNumber, fmtPercent, fmtPrice, toneClass } from '../format';
import { toast } from '../toast';
import type { WatchlistResponse } from '../types';

function marketPillClass(state: string | undefined): string {
  if (!state) return 'is-loading';
  if (/open/i.test(state) || state === '24/7') return 'is-open';
  if (/pre-market|after hours/i.test(state)) return 'is-extended';
  return 'is-closed';
}

export default function WatchlistPage() {
  const [data, setData] = useState<WatchlistResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const dataRef = useRef<WatchlistResponse | null>(null);
  const inFlightRef = useRef(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' | 'poll' = 'poll') => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    try {
      const next = await apiGet<WatchlistResponse>('/api/watchlist');
      dataRef.current = next;
      setData(next);
      setError(null);
      setLiveError(next.quotes.length === 0 && next.failed.length > 0 ? 'Market data is temporarily unavailable. Retrying…' : null);
    } catch (err) {
      const message = errorMessage(err);
      if (!dataRef.current) setError(message);
      else setLiveError(message);
    } finally {
      inFlightRef.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load('initial');
    const timer = window.setInterval(() => {
      if (!document.hidden) void load('poll');
    }, 5000);
    const onVisible = () => {
      if (!document.hidden) void load('poll');
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const handleRemove = async (symbol: string) => {
    if (removing) return;
    setRemoving(symbol);
    try {
      await apiSend<{ removed: boolean }>(`/api/watchlist/${encodeURIComponent(symbol)}`, 'DELETE');
      setData((previous) => {
        if (!previous) return previous;
        const next: WatchlistResponse = {
          ...previous,
          symbols: previous.symbols.filter((item) => item !== symbol),
          quotes: previous.quotes.filter((item) => item.symbol !== symbol),
          failed: previous.failed.filter((item) => item.symbol !== symbol),
        };
        dataRef.current = next;
        return next;
      });
      toast(`${symbol} removed from watchlist`, 'info');
      void load('poll');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setRemoving(null);
    }
  };

  const state = data?.marketState;
  const symbols = data?.symbols || [];
  const quoteMap = new Map((data?.quotes || []).map((quote) => [quote.symbol, quote]));

  return (
    <div className="page watchlist-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <span className={`market-pill ${marketPillClass(state)}`}>
            <span className="pulse-dot" aria-hidden="true" />
            {state || 'Connecting'}
          </span>
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">LIVE MARKET</p>
          <h1>Watchlist</h1>
        </div>
        <div className="head-actions">
          {symbols.length > 0 && (
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${editMode ? 'is-active' : ''}`}
              onClick={() => setEditMode((value) => !value)}
            >
              {editMode ? 'Done' : 'Edit'}
            </button>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setAddOpen(true)}>
            <Plus size={16} strokeWidth={2.4} /> Add
          </button>
        </div>
      </section>

      {loading && !data ? (
        <>
          <div className="index-strip">
            {[0, 1, 2].map((item) => (
              <div className="index-card" key={item}>
                <div className="skeleton skeleton-line w-50" />
                <div className="skeleton skeleton-line w-80 tall" />
                <div className="skeleton skeleton-line w-40" />
              </div>
            ))}
          </div>
          <div className="list-head">
            <div className="skeleton skeleton-line w-30" />
          </div>
          <div className="watchlist-card">
            {[0, 1, 2, 3, 4, 5].map((item) => (
              <div className="stock-row skeleton-row" key={item}>
                <div className="skeleton-main">
                  <div className="skeleton skeleton-line w-40 tall" />
                  <div className="skeleton skeleton-line w-70" />
                </div>
                <div className="skeleton skeleton-spark" />
                <div className="skeleton-price">
                  <div className="skeleton skeleton-line w-80 tall" />
                  <div className="skeleton skeleton-line w-60" />
                </div>
              </div>
            ))}
          </div>
        </>
      ) : error && !data ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>Market data is not loading</h2>
          <p>{error}</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setError(null);
              setLoading(true);
              void load('initial');
            }}
          >
            <RefreshCw size={16} /> Try again
          </button>
        </div>
      ) : data ? (
        <>
          {liveError && (
            <div className="status-banner warning" role="status">
              <WifiOff size={15} />
              <span>Live updates paused. {liveError}</span>
              <button type="button" className="text-btn" onClick={() => void load('refresh')}>
                Retry
              </button>
            </div>
          )}

          {data.indices.length > 0 && (
            <div className="index-strip" aria-label="Market indices">
              {data.indices.map((index) => {
                const tone = toneClass(index.changePercent);
                return (
                  <div className="index-card" key={index.symbol}>
                    <span className="index-label">{index.label}</span>
                    <strong className="index-value">{fmtNumber(index.price, 2)}</strong>
                    <span className={`index-change ${tone}`}>
                      {tone === 'up' ? <TrendingUp size={12} /> : tone === 'down' ? <TrendingDown size={12} /> : <Minus size={12} />}
                      {fmtPercent(index.changePercent)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="list-head">
            <div className="list-title">
              <span className="live-dot" aria-hidden="true" />
              <span>Live prices</span>
              <span className="count-pill">{symbols.length}</span>
            </div>
            <div className="list-status">
              <span className="updated-text">Updated {fmtClock(data.updatedAt)}</span>
              <button
                type="button"
                className="icon-btn subtle"
                onClick={() => void load('refresh')}
                aria-label="Refresh quotes now"
                disabled={refreshing}
              >
                <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
              </button>
            </div>
          </div>

          {symbols.length === 0 ? (
            <div className="state-card">
              <div className="state-icon accent">
                <Star size={24} />
              </div>
              <h2>Your watchlist is empty</h2>
              <p>Add stocks, ETFs, indices, or crypto to track live prices and analysis.</p>
              <button type="button" className="btn btn-primary" onClick={() => setAddOpen(true)}>
                <Plus size={16} /> Add your first ticker
              </button>
            </div>
          ) : (
            <>
              {editMode && <p className="edit-hint">Tap the minus button to remove a ticker. Tap Done when finished.</p>}
              <div className="watchlist-card">
                {symbols.map((symbol) => {
                  const quote = quoteMap.get(symbol);
                  if (!quote) {
                    return (
                      <div className="stock-row stock-row-failed" key={symbol}>
                        <div className="stock-main">
                          <span className="stock-symbol">{symbol}</span>
                          <span className="stock-name">Price unavailable right now</span>
                        </div>
                        <button type="button" className="text-btn" onClick={() => void load('refresh')}>
                          Retry
                        </button>
                      </div>
                    );
                  }
                  const trend = toneClass(quote.changePercent);
                  return (
                    <div className={`stock-row ${trend}`} key={quote.symbol}>
                      {editMode && (
                        <button
                          type="button"
                          className="remove-btn"
                          onClick={() => void handleRemove(quote.symbol)}
                          disabled={removing === quote.symbol}
                          aria-label={`Remove ${quote.symbol} from watchlist`}
                        >
                          {removing === quote.symbol ? <Loader2 size={16} className="spin" /> : <Minus size={16} strokeWidth={2.6} />}
                        </button>
                      )}
                      <Link
                        to={`/stock/${encodeURIComponent(quote.symbol)}`}
                        className="stock-row-link"
                        tabIndex={editMode ? -1 : 0}
                        onClick={(event) => {
                          if (editMode) event.preventDefault();
                        }}
                      >
                        <div className="stock-main">
                          <div className="stock-symbol-line">
                            <span className="stock-symbol">{quote.symbol}</span>
                            {quote.instrumentType === 'CRYPTOCURRENCY' && <span className="mini-tag">24/7</span>}
                          </div>
                          <span className="stock-name">{quote.name}</span>
                        </div>
                        <div className="stock-spark">
                          <Sparkline data={quote.sparkline} trend={trend} width={68} height={32} />
                        </div>
                        <div className="stock-price-block">
                          <span className="stock-price">{fmtPrice(quote.price, quote.currency)}</span>
                          <span className={`change-pill ${trend}`}>
                            {trend === 'up' ? (
                              <TrendingUp size={12} strokeWidth={2.2} />
                            ) : trend === 'down' ? (
                              <TrendingDown size={12} strokeWidth={2.2} />
                            ) : (
                              <Minus size={12} strokeWidth={2.2} />
                            )}
                            {fmtPercent(quote.changePercent)}
                          </span>
                        </div>
                      </Link>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <p className="page-footnote">
            Quotes, charts and company figures come from Yahoo Finance, with CNBC as a backup. Prices may be delayed. Analysis and signals are for
            information only and are not financial advice.
          </p>
        </>
      ) : null}

      <AddTickerSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        existingSymbols={symbols}
        onAdded={() => {
          setEditMode(false);
          void load('poll');
        }}
      />
    </div>
  );
}
