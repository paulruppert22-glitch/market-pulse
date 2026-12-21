import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Info, RefreshCw, Sparkles, WifiOff } from 'lucide-react';
import { apiGet, errorMessage } from '../api';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { ScoreRing } from '../components/ScoreRing';
import { SignalBadge } from '../components/SignalBadge';
import { fmtClock, fmtPercent, fmtPrice, signalClass, toneClass } from '../format';
import type { AnalysesResponse, Analysis, Signal } from '../types';

type Filter = 'all' | 'buy' | 'hold' | 'sell';

function signalFromScore(score: number): Signal {
  if (score >= 70) return 'Strong Buy';
  if (score >= 58) return 'Buy';
  if (score >= 43) return 'Hold';
  if (score >= 30) return 'Sell';
  return 'Strong Sell';
}

export default function AnalysisPage() {
  const [data, setData] = useState<AnalysesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');

  const dataRef = useRef<AnalysesResponse | null>(null);
  const inFlightRef = useRef(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' | 'poll' = 'poll') => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    try {
      const next = await apiGet<AnalysesResponse>('/api/analyses');
      dataRef.current = next;
      setData(next);
      setError(null);
      setLiveError(null);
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
    }, 30000);
    const onVisible = () => {
      if (!document.hidden) void load('poll');
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const analyses = data?.analyses || [];
  const counts = useMemo(() => {
    let bullish = 0;
    let neutral = 0;
    let bearish = 0;
    for (const item of analyses) {
      if (item.signal === 'Strong Buy' || item.signal === 'Buy') bullish += 1;
      else if (item.signal === 'Sell' || item.signal === 'Strong Sell') bearish += 1;
      else neutral += 1;
    }
    const averageScore = analyses.length
      ? Math.round(analyses.reduce((sum, item) => sum + item.score, 0) / analyses.length)
      : 50;
    return { bullish, neutral, bearish, averageScore, total: analyses.length };
  }, [analyses]);

  const filtered = useMemo(() => {
    if (filter === 'all') return analyses;
    if (filter === 'buy') return analyses.filter((item) => item.signal === 'Strong Buy' || item.signal === 'Buy');
    if (filter === 'sell') return analyses.filter((item) => item.signal === 'Sell' || item.signal === 'Strong Sell');
    return analyses.filter((item) => item.signal === 'Hold');
  }, [analyses, filter]);

  const avgSignal = signalFromScore(counts.averageScore);
  const filters: { key: Filter; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: counts.total },
    { key: 'buy', label: 'Buy', count: counts.bullish },
    { key: 'hold', label: 'Hold', count: counts.neutral },
    { key: 'sell', label: 'Sell', count: counts.bearish },
  ];

  return (
    <div className="page analysis-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">TRADE AI</p>
          <h1>AI Analysis</h1>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void load('refresh')}
            disabled={refreshing}
            aria-label="Refresh analysis now"
          >
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} /> Refresh
          </button>
        </div>
      </section>

      <p className="page-lead">
        Plain-English signals for every stock in your watchlist. Each score uses price trend, momentum, volume, volatility,
        support and resistance, and the 52-week range.
      </p>

      {liveError && data && (
        <div className="status-banner warning" role="status">
          <WifiOff size={15} />
          <span>Could not refresh analysis. {liveError}</span>
          <button type="button" className="text-btn" onClick={() => void load('refresh')}>
            Retry
          </button>
        </div>
      )}

      {loading && !data ? (
        <>
          <div className="card pulse-card pulse-skeleton">
            <div className="skeleton skeleton-line w-30" />
            <div className="skeleton skeleton-line w-60 huge" />
            <div className="skeleton skeleton-line w-90" />
          </div>
          <div className="analysis-grid">
            {[0, 1, 2, 3].map((item) => (
              <div className="card analysis-card skeleton-card" key={item}>
                <div className="skeleton skeleton-line w-40 tall" />
                <div className="skeleton skeleton-line w-70" />
                <div className="skeleton skeleton-circle" />
                <div className="skeleton skeleton-line w-90" />
                <div className="skeleton skeleton-line w-60" />
              </div>
            ))}
          </div>
        </>
      ) : error && !data ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>Analysis is not loading</h2>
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
          {analyses.length === 0 ? (
            <div className="state-card">
              <div className="state-icon accent">
                <Sparkles size={24} />
              </div>
              <h2>No stocks to analyze yet</h2>
              <p>Add a ticker to your watchlist, then come back to see its signal, score, and reasoning.</p>
              <Link to="/" className="btn btn-primary">
                Go to watchlist
              </Link>
            </div>
          ) : (
            <>
              <div className="card pulse-card">
                <div className="pulse-top">
                  <div>
                    <p className="section-kicker">WATCHLIST PULSE</p>
                    <div className="pulse-score-line">
                      <strong>{counts.averageScore}</strong>
                      <span>/100</span>
                      <SignalBadge signal={avgSignal} size="sm" />
                    </div>
                  </div>
                  <div className="pulse-updated">
                    <span className="live-dot" aria-hidden="true" />
                    Updated {fmtClock(data.updatedAt)}
                  </div>
                </div>
                <div className="pulse-bar" aria-hidden="true">
                  <span className="seg-up" style={{ width: `${(counts.bullish / counts.total) * 100}%` }} />
                  <span className="seg-hold" style={{ width: `${(counts.neutral / counts.total) * 100}%` }} />
                  <span className="seg-down" style={{ width: `${(counts.bearish / counts.total) * 100}%` }} />
                </div>
                <div className="pulse-legend">
                  <span className="legend-up">
                    <i /> {counts.bullish} bullish
                  </span>
                  <span className="legend-hold">
                    <i /> {counts.neutral} neutral
                  </span>
                  <span className="legend-down">
                    <i /> {counts.bearish} bearish
                  </span>
                  <span className="legend-note">Average score across {counts.total} symbols</span>
                </div>
              </div>

              {data.failed.length > 0 && (
                <div className="status-banner warning" role="status">
                  <Info size={15} />
                  <span>
                    Some symbols could not be analyzed: {data.failed.map((item) => item.symbol).join(', ')}. They will be
                    tried again on the next refresh.
                  </span>
                </div>
              )}

              <div className="segmented" role="tablist" aria-label="Filter analysis by signal">
                {filters.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={filter === item.key}
                    className={`segment-btn ${filter === item.key ? 'active' : ''}`}
                    onClick={() => setFilter(item.key)}
                  >
                    {item.label}
                    <span className="segment-count">{item.count}</span>
                  </button>
                ))}
              </div>

              {filtered.length === 0 ? (
                <div className="state-card compact">
                  <p>No {filter === 'hold' ? 'Hold' : filter === 'buy' ? 'Buy' : 'Sell'} signals in your watchlist right now.</p>
                  <button type="button" className="text-btn" onClick={() => setFilter('all')}>
                    Show all signals
                  </button>
                </div>
              ) : (
                <div className="analysis-grid">
                  {filtered.map((item: Analysis) => (
                    <AnalysisCard key={item.symbol} analysis={item} />
                  ))}
                </div>
              )}
            </>
          )}

          <div className="disclaimer-card">
            <Info size={17} aria-hidden="true" />
            <p>
              <strong>For information only. Not financial advice.</strong> Signals are generated automatically from
              historical and current price and volume data. They do not use analyst targets, earnings forecasts, or news
              sentiment. Markets can move against any signal.
            </p>
          </div>
        </>
      ) : null}
    </div>
  );
}

function AnalysisCard({ analysis }: { analysis: Analysis }) {
  const tone = toneClass(analysis.changePercent);
  return (
    <Link
      to={`/stock/${encodeURIComponent(analysis.symbol)}?focus=analysis`}
      className={`card analysis-card signal-border-${signalClass(analysis.signal)}`}
    >
      <div className="analysis-card-top">
        <div className="analysis-identity">
          <span className="analysis-symbol">{analysis.symbol}</span>
          <span className="analysis-name">{analysis.name}</span>
        </div>
        <SignalBadge signal={analysis.signal} size="sm" />
      </div>

      <div className="analysis-card-mid">
        <ScoreRing score={analysis.score} signal={analysis.signal} size={74} stroke={7} />
        <div className="analysis-card-copy">
          <p className="analysis-card-summary">{analysis.summary}</p>
          <div className="analysis-chip-row">
            <span className="meta-chip">Confidence {analysis.confidence}</span>
            <span className="meta-chip">Risk {analysis.riskLevel}</span>
          </div>
        </div>
      </div>

      <div className="analysis-card-foot">
        <span className="analysis-price">
          {fmtPrice(analysis.price, analysis.currency)} <em className={tone}>{fmtPercent(analysis.changePercent)}</em>
        </span>
        <span className="view-link">
          View details <ArrowRight size={14} />
        </span>
      </div>
    </Link>
  );
}
