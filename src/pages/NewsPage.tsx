import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Info, Newspaper, RefreshCw, WifiOff } from 'lucide-react';
import { apiGet, errorMessage } from '../api';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { NewsCard } from '../components/NewsCard';
import { fmtClock } from '../format';
import type { NewsResponse } from '../types';

type Scope = 'market' | 'watchlist';

export default function NewsPage() {
  const [scope, setScope] = useState<Scope>('market');
  const [data, setData] = useState<NewsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);

  const dataRef = useRef<NewsResponse | null>(null);
  const requestIdRef = useRef(0);

  const load = useCallback(async (targetScope: Scope, mode: 'initial' | 'refresh' | 'poll' = 'poll') => {
    const requestId = ++requestIdRef.current;
    if (mode === 'initial') {
      dataRef.current = null;
      setData(null);
      setLoading(true);
      setError(null);
      setLiveError(null);
    }
    if (mode === 'refresh') setRefreshing(true);
    try {
      const path = targetScope === 'watchlist' ? '/api/news?scope=watchlist' : '/api/news';
      const next = await apiGet<NewsResponse>(path);
      if (requestId !== requestIdRef.current) return;
      dataRef.current = next;
      setData(next);
      setError(null);
      setLiveError(null);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      const message = errorMessage(err);
      if (!dataRef.current) setError(message);
      else setLiveError(message);
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(scope, 'initial');
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(scope, 'poll');
    }, 120000);
    const onVisible = () => {
      if (!document.hidden) void load(scope, 'poll');
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [scope, load]);

  const items = data?.items || [];
  const isEmptyWatchlist = scope === 'watchlist' && data && (data.symbols || []).length === 0;
  const listAllocations = data?.lists || [];
  const showListPriority = scope === 'watchlist' && listAllocations.length > 1;
  const zeroSlotLists = showListPriority
    ? listAllocations.filter((list) => list.symbolCount > 0 && list.slots === 0)
    : [];

  return (
    <div className="page news-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">MARKET NEWS</p>
          <h1>News</h1>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void load(scope, 'refresh')}
            disabled={refreshing || loading}
            aria-label="Refresh news"
          >
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} /> Refresh
          </button>
        </div>
      </section>

      <p className="page-lead">
        Latest business and market headlines from CNBC and MarketWatch. Switch to My Stocks to see headlines for your
        watchlist tickers.
      </p>

      <div className="segmented" role="tablist" aria-label="News feed">
        <button
          type="button"
          role="tab"
          aria-selected={scope === 'market'}
          className={`segment-btn ${scope === 'market' ? 'active' : ''}`}
          onClick={() => setScope('market')}
        >
          Market
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={scope === 'watchlist'}
          className={`segment-btn ${scope === 'watchlist' ? 'active' : ''}`}
          onClick={() => setScope('watchlist')}
        >
          My Stocks
        </button>
      </div>

      {liveError && data && (
        <div className="status-banner warning" role="status">
          <WifiOff size={15} />
          <span>Could not refresh news. {liveError}</span>
          <button type="button" className="text-btn" onClick={() => void load(scope, 'refresh')}>
            Retry
          </button>
        </div>
      )}

      {showListPriority && (
        <div className="news-rule" role="note">
          <Info size={14} aria-hidden="true" />
          <p>
            Stories from your top watchlists come first. Low-priority lists show less news.
            {zeroSlotLists.length > 0 && (
              <>
                {' '}
                No news slots: {zeroSlotLists.map((list) => list.name).join(', ')}.
              </>
            )}
          </p>
        </div>
      )}

      {loading && !data ? (
        <>
          <div className="news-grid">
            {[0, 1, 2, 3, 4].map((item) => (
              <div className="card news-card skeleton-card" key={item}>
                <div className="skeleton skeleton-line w-40" />
                <div className="skeleton skeleton-line w-90 tall" />
                <div className="skeleton skeleton-line w-70" />
                <div className="skeleton skeleton-line w-80" />
              </div>
            ))}
          </div>
        </>
      ) : error && !data ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>News is not loading</h2>
          <p>{error}</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setError(null);
              void load(scope, 'initial');
            }}
          >
            <RefreshCw size={16} /> Try again
          </button>
        </div>
      ) : data ? (
        isEmptyWatchlist ? (
          <div className="state-card">
            <div className="state-icon accent">
              <Newspaper size={24} />
            </div>
            <h2>No watchlist news yet</h2>
            <p>Add tickers to your watchlist to see headlines for the stocks you follow.</p>
            <Link to="/" className="btn btn-primary">
              Go to watchlist
            </Link>
          </div>
        ) : items.length === 0 ? (
          <div className="state-card">
            <div className="state-icon accent">
              <Newspaper size={24} />
            </div>
            <h2>No headlines right now</h2>
            <p>Try refreshing in a moment. News feeds update through the day.</p>
            <button type="button" className="btn btn-primary" onClick={() => void load(scope, 'refresh')}>
              <RefreshCw size={16} /> Refresh
            </button>
          </div>
        ) : (
          <>
            <div className="list-head">
              <div className="list-title">
                <span>{scope === 'market' ? 'Top market headlines' : 'News for your watchlist'}</span>
                <span className="count-pill">{items.length}</span>
              </div>
              <span className="updated-text">Updated {fmtClock(data.updatedAt)}</span>
            </div>
            {data.failed && data.failed.length > 0 && (
              <div className="status-banner subtle" role="status">
                <Info size={15} />
                <span>No news found for: {data.failed.map((item) => item.symbol).join(', ')}.</span>
              </div>
            )}
            <div className="news-grid">
              {items.map((item) => (
                <NewsCard
                  key={item.id}
                  item={item}
                  showTicker={scope === 'watchlist'}
                  showList={showListPriority}
                />
              ))}
            </div>
            <p className="page-footnote">
              Headlines open on the publisher&apos;s website. Sources: CNBC, MarketWatch, Yahoo Finance, Bing News and
              Google News. News is shown for information and is not financial advice.
            </p>
          </>
        )
      ) : null}
    </div>
  );
}
