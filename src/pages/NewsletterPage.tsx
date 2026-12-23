import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  Mail,
  MailPlus,
  Newspaper,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  WifiOff,
} from 'lucide-react';
import { apiGet, apiSend, errorMessage } from '../api';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { fmtNumber, fmtPercent, fmtPrice, toneClass } from '../format';
import { toast } from '../toast';
import type {
  NewsletterIssue,
  NewsletterMover,
  NewsletterNewsItem,
  NewsletterPersonalStock,
  NewsletterState,
} from '../types';

const LOAD_TIMEOUT_MS = 60000;
const POLL_MS = 60000;

function etFormat(ms: number, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...options }).format(new Date(ms));
}

function fmtEtClock(ms: number): string {
  return `${etFormat(ms, { hour: 'numeric', minute: '2-digit' })} ET`;
}

function fmtNewsWhen(ms: number): string {
  return `${etFormat(ms, { month: 'short', day: 'numeric' })} · ${fmtEtClock(ms)}`;
}

function fmtShortDateKey(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey || '');
  if (!match) return dateKey || '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function hasMove(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export default function NewsletterPage() {
  const [state, setState] = useState<NewsletterState | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIssue, setSelectedIssue] = useState<NewsletterIssue | null>(null);
  const [issueLoadingId, setIssueLoadingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const stateRef = useRef<NewsletterState | null>(null);
  const inFlightRef = useRef(false);
  const viewerRef = useRef<HTMLDivElement | null>(null);

  const scrollToViewer = useCallback(() => {
    window.requestAnimationFrame(() => {
      viewerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);

  const load = useCallback(async (mode: 'initial' | 'refresh' | 'poll' = 'poll') => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    try {
      const next = await apiGet<NewsletterState>('/api/newsletters', LOAD_TIMEOUT_MS);
      stateRef.current = next;
      setState(next);
      setError(null);
      setLiveError(null);
    } catch (err) {
      const message = errorMessage(err);
      if (!stateRef.current) setError(message);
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
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void load('poll');
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const viewIssue = useCallback(
    async (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      if (id === current.latestDailyId) {
        setSelectedId(null);
        setSelectedIssue(null);
        scrollToViewer();
        return;
      }
      if (id === current.latest?.id) {
        setSelectedId(id);
        setSelectedIssue(current.latest);
        scrollToViewer();
        return;
      }
      if (selectedId === id && selectedIssue) {
        scrollToViewer();
        return;
      }
      setIssueLoadingId(id);
      try {
        const res = await apiGet<{ issue: NewsletterIssue }>(
          `/api/newsletters/issues/${encodeURIComponent(id)}`,
          LOAD_TIMEOUT_MS
        );
        setSelectedId(id);
        setSelectedIssue(res.issue);
        setLiveError(null);
        scrollToViewer();
      } catch (err) {
        setLiveError(errorMessage(err));
      } finally {
        setIssueLoadingId(null);
      }
    },
    [scrollToViewer, selectedId, selectedIssue]
  );

  const createExtra = useCallback(async () => {
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const next = await apiSend<NewsletterState>('/api/newsletters/extra', 'POST', undefined, LOAD_TIMEOUT_MS);
      stateRef.current = next;
      setState(next);
      setSelectedId(next.createdIssueId || null);
      setSelectedIssue(next.createdIssueId && next.latest?.id === next.createdIssueId ? next.latest : null);
      setLiveError(null);
      toast('Your extra newsletter is ready', 'success');
      scrollToViewer();
    } catch (err) {
      setCreateError(errorMessage(err));
      void load('refresh');
    } finally {
      setCreating(false);
    }
  }, [creating, load, scrollToViewer]);

  const displayed: NewsletterIssue | null =
    selectedId && selectedIssue ? selectedIssue : state?.latestDaily ?? state?.latest ?? null;
  const isLatestDaily = Boolean(displayed && state && displayed.id === state.latestDailyId);
  const isTodayExtra = Boolean(displayed && state && displayed.kind === 'extra' && displayed.date === state.todayDate);
  const viewerEyebrow = isLatestDaily ? "TODAY'S ISSUE" : isTodayExtra ? "TODAY'S EXTRA ISSUE" : 'PAST ISSUE';
  const viewerTitle = isLatestDaily ? "Today's issue" : isTodayExtra ? 'Your extra issue' : 'Past issue';
  const viewerSub = isLatestDaily
    ? state?.dailyIsToday
      ? 'Today’s daily issue is ready. A new issue is written after each US market close.'
      : 'This is the latest daily issue. The next one is written after the US market closes today.'
    : isTodayExtra
      ? 'You made this extra issue today. Your regular daily issue is separate.'
      : `An earlier issue from ${displayed?.dateLabel || ''}.`;

  return (
    <div className="page newsletter-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">YOUR NEWSLETTER</p>
          <h1>Newsletter</h1>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void load('refresh')}
            disabled={refreshing || loading}
            aria-label="Refresh newsletters"
          >
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} /> Refresh
          </button>
        </div>
      </section>

      <p className="page-lead">
        A new issue is written after the US market closes each trading day. It covers the day’s market news, the main
        index and sector moves, and the stocks that moved most. Your issue also covers the stocks in your portfolio and
        watchlist, so it is different for every person. You can make one extra issue each day whenever you want.
      </p>

      {liveError && state && (
        <div className="status-banner warning" role="status">
          <WifiOff size={15} />
          <span>Could not refresh your newsletter. {liveError}</span>
          <button type="button" className="text-btn" onClick={() => void load('refresh')}>
            Retry
          </button>
        </div>
      )}

      {loading && !state ? (
        <>
          <div className="card nl-action">
            <div className="skeleton skeleton-line w-30 tall" />
            <div className="skeleton skeleton-line w-90" />
            <div className="skeleton skeleton-line w-60" />
          </div>
          <div className="card nl-issue nl-issue-skeleton">
            <div className="skeleton skeleton-line w-40 tall" />
            <div className="skeleton skeleton-line w-70" />
            <div className="skeleton skeleton-line w-90" />
            <div className="skeleton skeleton-line w-90" />
            <div className="skeleton skeleton-line w-60" />
          </div>
          <p className="ideas-loading-note">Writing your newsletter from live market data…</p>
        </>
      ) : error && !state ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>Your newsletter is not loading</h2>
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
      ) : state ? (
        <>
          <section className="card nl-action" aria-labelledby="nl-extra-title">
            <div className="nl-action-head">
              <span className="nl-action-icon" aria-hidden="true">
                <MailPlus size={20} />
              </span>
              <div className="nl-action-copy">
                <h2 id="nl-extra-title">
                  {state.extra.usedToday ? 'Extra newsletter used for today' : 'Want a second newsletter today?'}
                </h2>
                <p>
                  {state.extra.usedToday
                    ? `You made your extra issue today${state.extra.createdLabel ? ` at ${state.extra.createdLabel}` : ''}. You can make another one on ${state.extra.availableLabel}.`
                    : 'You can make one extra newsletter each day whenever you want. It uses the latest prices, headlines and your current stocks. The regular daily issue still comes after the US market closes.'}
                </p>
              </div>
              <span className={`count-pill ${state.extra.usedToday ? '' : 'accent'}`}>
                {state.extra.usedToday ? 'Used today' : 'Available today'}
              </span>
            </div>

            {createError && (
              <p className="nl-error" role="alert">
                {createError}
              </p>
            )}

            <div className="nl-action-foot">
              {state.extra.usedToday && state.extra.createdIssueId && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void viewIssue(state.extra.createdIssueId as string)}
                  disabled={creating || issueLoadingId === state.extra.createdIssueId}
                >
                  <Mail size={15} /> Read your extra issue
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary nl-create-btn"
                onClick={() => void createExtra()}
                disabled={creating || state.extra.usedToday}
              >
                {creating ? (
                  <>
                    <Loader2 size={16} className="spin" /> Writing your newsletter…
                  </>
                ) : state.extra.usedToday ? (
                  <>
                    <CheckCircle2 size={16} /> Used for today
                  </>
                ) : (
                  <>
                    <MailPlus size={16} /> Create newsletter now
                  </>
                )}
              </button>
            </div>
            <p className="nl-action-note">
              One extra issue per day. The button resets at 12:00 AM ET. The daily issue is separate and is not used up.
            </p>
          </section>

          <section className="nl-viewer" aria-labelledby="nl-viewer-title" ref={viewerRef}>
            <div className="nl-viewer-head">
              <div>
                <p className="eyebrow">{viewerEyebrow}</p>
                <h2 id="nl-viewer-title">{viewerTitle}</h2>
              </div>
              {issueLoadingId && (
                <span className="nl-loading-chip" role="status">
                  <Loader2 size={13} className="spin" /> Loading issue…
                </span>
              )}
            </div>
            <p className="nl-viewer-sub">{viewerSub}</p>

            {displayed ? (
              <IssueView issue={displayed} />
            ) : (
              <div className="state-card">
                <div className="state-icon accent">
                  <Mail size={24} />
                </div>
                <h2>No issues yet</h2>
                <p>Your first issue will be ready right after this. Tap refresh in a moment.</p>
              </div>
            )}
          </section>

          <section className="nl-past" aria-labelledby="nl-past-title">
            <div className="nl-section-head">
              <h2 id="nl-past-title">Past issues</h2>
              <p>Today’s issue and earlier issues. Tap one to read it.</p>
            </div>
            <div className="nl-issue-list">
              {state.issues.map((summary) => {
                const active = displayed?.id === summary.id;
                return (
                  <button
                    key={summary.id}
                    type="button"
                    className={`nl-issue-item ${active ? 'active' : ''}`}
                    onClick={() => void viewIssue(summary.id)}
                    aria-current={active ? 'true' : undefined}
                    disabled={issueLoadingId === summary.id}
                  >
                    <span className={`nl-issue-icon ${summary.kind}`} aria-hidden="true">
                      {summary.kind === 'extra' ? <MailPlus size={16} /> : <Newspaper size={16} />}
                    </span>
                    <span className="nl-issue-main">
                      <span className="nl-issue-item-title">
                        {summary.kind === 'extra' ? 'Extra issue' : 'Daily issue'}
                        {summary.id === state.latestDailyId && <span className="nl-mini-badge">Latest daily</span>}
                      </span>
                      <span className="nl-issue-item-sub">
                        {fmtShortDateKey(summary.date)}
                        {summary.kind === 'extra' ? ` · ${fmtEtClock(summary.createdAt)}` : ''} ·{' '}
                        {summary.scope === 'personal' ? `${summary.symbolCount} of your stocks` : 'General issue'}
                      </span>
                    </span>
                    {issueLoadingId === summary.id ? (
                      <Loader2 size={15} className="spin" aria-hidden="true" />
                    ) : (
                      <ArrowRight size={15} aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <div className="disclaimer-card">
            <Info size={17} aria-hidden="true" />
            <p>
              <strong>About your newsletter.</strong> The daily issue is built from real market data and public news
              feeds after the US market closes. Your personal part uses only the tickers in your portfolio and
              watchlist. Missing figures are stated, never made up. For information only. Not financial advice.
            </p>
          </div>

          <p className="page-footnote">
            Market data comes from CNBC, with Yahoo Finance as a backup. News comes from public feeds such as CNBC and
            MarketWatch. Prices may be delayed. Issues are saved to your account. {state.email.note}
          </p>
        </>
      ) : null}
    </div>
  );
}

function IssueView({ issue }: { issue: NewsletterIssue }) {
  const market = issue.market;
  const personal = issue.personal;
  const maxSectorMove = Math.max(1, ...market.sectors.map((sector) => Math.abs(sector.changePercent ?? 0)));
  const hasPersonalStocks = personal.scope === 'personal' && personal.symbols.length > 0;

  return (
    <article className="card nl-issue" aria-label={`${issue.title}, ${issue.dateLabel}`}>
      <header className="nl-issue-head">
        <div className="nl-issue-badges">
          <span className={`nl-badge ${issue.kind === 'extra' ? 'extra' : 'daily'}`}>
            {issue.kind === 'extra' ? 'Extra issue' : 'Daily issue'}
          </span>
          <span className={`nl-badge ${hasPersonalStocks ? 'personal' : ''}`}>
            {hasPersonalStocks ? 'For you' : 'General issue'}
          </span>
        </div>
        <h3 className="nl-issue-title-main">{issue.title}</h3>
        <p className="nl-issue-meta">
          <CalendarDays size={14} aria-hidden="true" />
          <span>{issue.dateLabel}</span>
        </p>
        <p className="nl-issue-meta">
          <Clock size={14} aria-hidden="true" />
          <span>
            {issue.asOfLabel}
            {issue.kind === 'extra' ? ` · Made at ${fmtEtClock(issue.createdAt)}` : ''}
          </span>
        </p>
      </header>

      {hasPersonalStocks ? (
        <section className="nl-section" aria-labelledby="nl-your-stocks">
          <div className="nl-section-head">
            <h4 id="nl-your-stocks">Your stocks today</h4>
            <p>
              {personal.symbols.length} {personal.symbols.length === 1 ? 'stock' : 'stocks'} from your portfolio and
              watchlist. Each one shows its move for this issue and related news.
            </p>
          </div>
          {personal.note && <p className="nl-missing">{personal.note}</p>}
          <div className="nl-stock-grid">
            {personal.symbols.map((item) => (
              <PersonalStockCard key={item.symbol} item={item} />
            ))}
          </div>
        </section>
      ) : (
        <section className="nl-section">
          <div className="nl-general-note">
            <Info size={16} aria-hidden="true" />
            <p>
              {personal.note || 'Your portfolio and watchlist are empty, so this is the general market issue.'}
            </p>
          </div>
        </section>
      )}

      <section className="nl-section" aria-labelledby="nl-market-today">
        <div className="nl-section-head">
          <h4 id="nl-market-today">Market today</h4>
          <p>
            {market.mode === 'extra'
              ? 'A live look at the main indexes and sectors from when you made this issue.'
              : 'The main indexes and sectors at the close.'}
          </p>
        </div>
        <p className="nl-summary">{market.summary}</p>

        {market.indices.length > 0 && (
          <div className="nl-index-grid">
            {market.indices.map((index) => (
              <div className="nl-index" key={index.symbol}>
                <span className="nl-index-label">{index.label}</span>
                <span className="nl-index-value">{fmtNumber(index.value, 2)}</span>
                {hasMove(index.changePercent) && (
                  <span className={`nl-change ${toneClass(index.changePercent)}`}>
                    {fmtPercent(index.changePercent)}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        {market.sectors.length > 0 && (
          <>
            <h5 className="nl-subhead">Sector moves</h5>
            <div className="nl-sector-grid">
              {market.sectors.map((sector) => {
                const pct = sector.changePercent ?? 0;
                const tone = toneClass(pct);
                const width = `${Math.max(6, Math.round((Math.abs(pct) / maxSectorMove) * 100))}%`;
                return (
                  <div className="nl-sector-row" key={sector.symbol}>
                    <div className="nl-sector-top">
                      <span className="nl-sector-label">
                        {sector.label} <span className="nl-sector-symbol">{sector.symbol}</span>
                      </span>
                      <span className={`nl-change ${tone}`}>{fmtPercent(sector.changePercent)}</span>
                    </div>
                    <span className={`nl-sector-bar ${tone}`} aria-hidden="true">
                      <span style={{ width }} />
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      <section className="nl-section" aria-labelledby="nl-stocks-of-day">
        <div className="nl-section-head">
          <h4 id="nl-stocks-of-day">Stocks of the day</h4>
          <p>
            Large moves of {fmtNumber(market.moverMinPercent, 0)}% or more from our {market.scan.universeSize}-stock
            scan list. Sorted by the size of the move.
          </p>
        </div>
        <div className="nl-movers-grid">
          <MoverList
            title="Top gainers"
            tone="up"
            movers={market.gainers}
            empty={`No stock in the scan rose ${fmtNumber(market.moverMinPercent, 0)}% or more in this session.`}
          />
          <MoverList
            title="Top losers"
            tone="down"
            movers={market.losers}
            empty={`No stock in the scan fell ${fmtNumber(market.moverMinPercent, 0)}% or more in this session.`}
          />
        </div>
        {market.scan.scanned > 0 && (
          <p className="nl-scan-line">
            {market.scan.scanned} of {market.scan.universeSize} stocks in the scan had price data:{' '}
            {market.scan.advancers} rose and {market.scan.decliners} fell.
          </p>
        )}
      </section>

      <section className="nl-section" aria-labelledby="nl-news-of-day">
        <div className="nl-section-head">
          <h4 id="nl-news-of-day">News of the day</h4>
          <p>Headlines from public market news feeds.</p>
        </div>
        {market.news.length > 0 ? (
          <ul className="nl-news-list">
            {market.news.map((item) => (
              <NewsLink key={item.id} item={item} />
            ))}
          </ul>
        ) : (
          <p className="nl-muted">No market news was found for this issue.</p>
        )}
      </section>

      {market.missing.length > 0 && (
        <section className="nl-section" aria-label="Data notes">
          <ul className="nl-missing-list">
            {market.missing.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      )}

      <footer className="nl-issue-foot">
        {market.notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        <p>{issue.disclaimer}</p>
      </footer>
    </article>
  );
}

function PersonalStockCard({ item }: { item: NewsletterPersonalStock }) {
  const tone = toneClass(item.changePercent);
  const hasPrice = hasMove(item.price) && hasMove(item.changePercent);
  return (
    <div className="nl-stock">
      <div className="nl-stock-top">
        <div className="nl-stock-id">
          <Link to={`/stock/${encodeURIComponent(item.symbol)}`} className="nl-stock-symbol">
            {item.symbol}
          </Link>
          {item.name && item.name !== item.symbol && <span className="nl-stock-name">{item.name}</span>}
        </div>
        <span className="nl-src-chips">
          {item.sources.includes('portfolio') && <span className="nl-src-chip portfolio">Portfolio</span>}
          {item.sources.includes('watchlist') && <span className="nl-src-chip">Watchlist</span>}
        </span>
      </div>

      {hasPrice ? (
        <div className="nl-stock-price-row">
          <span className="nl-stock-price">{fmtPrice(item.price, item.currency)}</span>
          <span className={`nl-change ${tone}`}>
            {tone === 'up' ? (
              <TrendingUp size={12} strokeWidth={2.2} aria-hidden="true" />
            ) : tone === 'down' ? (
              <TrendingDown size={12} strokeWidth={2.2} aria-hidden="true" />
            ) : null}
            {fmtPercent(item.changePercent)}
          </span>
        </div>
      ) : null}

      {item.note && <p className="nl-missing">{item.note}</p>}

      {item.news.length > 0 ? (
        <ul className="nl-stock-news">
          {item.news.map((news) => (
            <li key={news.id}>
              <a className="nl-news-link" href={news.link} target="_blank" rel="noreferrer">
                <span className="nl-news-title">
                  {news.title} <ExternalLink size={11} aria-hidden="true" />
                </span>
                <span className="nl-news-meta">
                  {news.source} · {fmtNewsWhen(news.publishedAt)}
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="nl-muted">No news found for this stock for this issue.</p>
      )}
    </div>
  );
}

function MoverList({
  title,
  tone,
  movers,
  empty,
}: {
  title: string;
  tone: 'up' | 'down';
  movers: NewsletterMover[];
  empty: string;
}) {
  return (
    <div className={`nl-movers ${tone}`}>
      <h5 className="nl-movers-title">
        <span className={`nl-movers-icon ${tone}`} aria-hidden="true">
          {tone === 'up' ? <TrendingUp size={15} /> : <TrendingDown size={15} />}
        </span>
        {title}
      </h5>
      {movers.length === 0 ? (
        <p className="nl-muted">{empty}</p>
      ) : (
        <ul className="nl-movers-list">
          {movers.map((mover) => (
            <li key={mover.symbol}>
              <Link to={`/stock/${encodeURIComponent(mover.symbol)}`} className="nl-mover">
                <span className="nl-mover-id">
                  <span className="nl-mover-symbol">{mover.symbol}</span>
                  {mover.name && mover.name !== mover.symbol && (
                    <span className="nl-mover-name">{mover.name}</span>
                  )}
                </span>
                <span className="nl-mover-nums">
                  <span className="nl-mover-price">{fmtPrice(mover.price)}</span>
                  <span className={`nl-change ${toneClass(mover.changePercent)}`}>
                    {fmtPercent(mover.changePercent)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewsLink({ item }: { item: NewsletterNewsItem }) {
  return (
    <li>
      <a className="nl-news-item" href={item.link} target="_blank" rel="noreferrer">
        <span className="nl-news-item-title">
          {item.title} <ExternalLink size={12} aria-hidden="true" />
        </span>
        <span className="nl-news-meta">
          {item.source} · {fmtNewsWhen(item.publishedAt)}
        </span>
      </a>
    </li>
  );
}
