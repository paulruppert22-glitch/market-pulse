import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Info, Lightbulb, RefreshCw, ShieldAlert, TrendingDown, TrendingUp, WifiOff } from 'lucide-react';
import { apiGet, errorMessage } from '../api';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { fmtClock, fmtCompact, fmtNumber, fmtPercent, fmtPrice, toneClass } from '../format';
import type { IdeasResponse, StockIdea } from '../types';

type IdeaKind = 'buy' | 'short';
const IDEAS_TIMEOUT_MS = 60000;

export default function IdeasPage() {
  const [data, setData] = useState<IdeasResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);

  const dataRef = useRef<IdeasResponse | null>(null);
  const inFlightRef = useRef(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' | 'poll' = 'poll') => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    try {
      const next = await apiGet<IdeasResponse>('/api/ideas', IDEAS_TIMEOUT_MS);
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

  return (
    <div className="page ideas-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">STOCK IDEAS</p>
          <h1>Ideas</h1>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void load('refresh')}
            disabled={refreshing || loading}
            aria-label="Refresh ideas now"
          >
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} /> Refresh
          </button>
        </div>
      </section>

      <p className="page-lead">
        Two lists built from live market data. Buy ideas are niche small and mid-cap stocks with strong upward
        momentum and low P/E. Short ideas are overvalued or weakening stocks with heavy downward momentum. We scan{' '}
        {data ? `${data.universeSize} stocks` : 'a fixed list of small and mid-cap stocks'} and refresh the lists about
        once a minute.
      </p>

      {liveError && data && (
        <div className="status-banner warning" role="status">
          <WifiOff size={15} />
          <span>Could not refresh ideas. {liveError}</span>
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
          <div className="ideas-grid">
            {[0, 1, 2, 3].map((item) => (
              <div className="card idea-card skeleton-card" key={item}>
                <div className="skeleton skeleton-line w-40 tall" />
                <div className="skeleton skeleton-line w-70" />
                <div className="skeleton skeleton-line w-90" />
                <div className="skeleton skeleton-line w-90" />
                <div className="skeleton skeleton-line w-60" />
              </div>
            ))}
          </div>
          <p className="ideas-loading-note">Scanning live prices, daily candles, volume and company figures…</p>
        </>
      ) : error && !data ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>Ideas are not loading</h2>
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
          <div className="ideas-meta-line" role="status">
            <span className="ideas-updated">
              <span className="live-dot" aria-hidden="true" />
              Updated {fmtClock(data.updatedAt)}
            </span>
            <span>{data.scanned} of {data.universeSize} stocks checked</span>
            <span>
              {data.buyCount} passed buy rules · {data.shortCount} passed short rules
            </span>
          </div>

          {data.buy.length === 0 && data.short.length === 0 ? (
            <div className="state-card">
              <div className="state-icon accent">
                <Lightbulb size={24} />
              </div>
              <h2>No ideas pass the rules right now</h2>
              <p>
                We checked {data.scanned} stocks with live prices and daily candles. None met the full rule set. Check
                again in a few minutes.
              </p>
              <button type="button" className="btn btn-primary" onClick={() => void load('refresh')}>
                <RefreshCw size={16} /> Refresh ideas
              </button>
            </div>
          ) : (
            <>
              <IdeaSection kind="buy" data={data} />
              <IdeaSection kind="short" data={data} />
            </>
          )}

          <div className="disclaimer-card">
            <Info size={17} aria-hidden="true" />
            <p>
              <strong>How these lists work.</strong> {data.rules.buy} {data.rules.short} Each score runs from 0 to 100:
              momentum or weakness gives up to 60 points, and value or overvaluation gives up to 40 points. Missing
              figures are stated in the reason and left out of the score. For information only. Not financial advice.
            </p>
          </div>

          <p className="page-footnote">
            Prices, daily candles, volume, P/E and market cap come from {data.source}. P/E uses the latest reported
            figure from the quote source. Prices may be delayed and can move against any idea. Lists update about once a
            minute while this page is open. For information only — not financial advice.
          </p>
        </>
      ) : null}
    </div>
  );
}

function IdeaSection({ kind, data }: { kind: IdeaKind; data: IdeasResponse }) {
  const isBuy = kind === 'buy';
  const ideas = isBuy ? data.buy : data.short;
  const total = isBuy ? data.buyCount : data.shortCount;
  return (
    <section className="ideas-section" aria-labelledby={`ideas-${kind}-title`}>
      <div className="ideas-section-head">
        <div className="ideas-section-title">
          <span className={`ideas-icon ${isBuy ? 'up' : 'down'}`} aria-hidden="true">
            {isBuy ? <TrendingUp size={18} /> : <TrendingDown size={18} />}
          </span>
          <div>
            <h2 id={`ideas-${kind}-title`}>{isBuy ? 'Stocks to buy' : 'Stocks to short'}</h2>
            <p>
              {isBuy
                ? 'Niche small and mid caps with strong upward momentum and low P/E. Sorted by score.'
                : 'Overvalued or weakening stocks with heavy downward momentum. Sorted by score.'}
            </p>
          </div>
        </div>
        <span className="count-pill">{ideas.length}</span>
      </div>

      {!isBuy && (
        <p className="ideas-risk-line" role="note">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>{data.shortWarning}</span>
        </p>
      )}

      {ideas.length === 0 ? (
        <div className="state-card compact">
          <p>
            No stocks pass the {isBuy ? 'buy' : 'short'} rules right now. We checked {data.scanned} stocks. The rules are
            strict on purpose, so the list can be empty. Check again in a few minutes.
          </p>
        </div>
      ) : (
        <>
          <div className="ideas-grid">
            {ideas.map((idea) => (
              <IdeaCard key={idea.symbol} idea={idea} kind={kind} />
            ))}
          </div>
          {total > ideas.length && (
            <p className="ideas-more">
              Showing the top {ideas.length} of {total} stocks that pass the {isBuy ? 'buy' : 'short'} rules.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function IdeaCard({ idea, kind }: { idea: StockIdea; kind: IdeaKind }) {
  const isBuy = kind === 'buy';
  const tone = toneClass(idea.changePercent);
  return (
    <Link to={`/stock/${encodeURIComponent(idea.symbol)}`} className={`card idea-card idea-${kind}`}>
      <div className="idea-top">
        <div className="analysis-identity">
          <span className="analysis-symbol">{idea.symbol}</span>
          <span className="analysis-name">{idea.name}</span>
        </div>
        <div
          className="idea-score"
          aria-label={`${isBuy ? 'Buy' : 'Short'} score ${idea.score} out of 100`}
        >
          <strong>{idea.score}</strong>
          <span>score /100</span>
        </div>
      </div>

      <div className="idea-price-row">
        <span className="idea-price">{fmtPrice(idea.price, idea.currency)}</span>
        {idea.changePercent != null && (
          <span className={`idea-change ${tone}`}>
            {tone === 'up' ? (
              <TrendingUp size={12} strokeWidth={2.2} aria-hidden="true" />
            ) : tone === 'down' ? (
              <TrendingDown size={12} strokeWidth={2.2} aria-hidden="true" />
            ) : null}
            {fmtPercent(idea.changePercent)} today
          </span>
        )}
      </div>

      <p className="idea-reason">{idea.reason}</p>

      <div className="idea-chips">
        <span className="meta-chip">1M {fmtPercent(idea.metrics.return1M, 1)}</span>
        <span className="meta-chip">3M {fmtPercent(idea.metrics.return3M, 1)}</span>
        <span className="meta-chip">P/E {idea.peRatio != null ? fmtNumber(idea.peRatio, 1) : 'n/a'}</span>
        <span className="meta-chip">
          Mkt cap {idea.marketCap != null ? fmtCompact(idea.marketCap, '$') : 'n/a'}
        </span>
      </div>

      <div className="idea-foot">
        <span className="idea-parts">
          <span>
            {isBuy ? 'Momentum' : 'Weakness'} <strong>{idea.scoreParts.primary}</strong>/60
          </span>
          <span>
            {isBuy ? 'Value' : 'Overvaluation'} <strong>{idea.scoreParts.secondary}</strong>/40
          </span>
        </span>
        <span className="view-link">
          View stock <ArrowRight size={14} />
        </span>
      </div>
    </Link>
  );
}
