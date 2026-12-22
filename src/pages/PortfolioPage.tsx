import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  EyeOff,
  ImageUp,
  Info,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Trash2,
  TrendingDown,
  TrendingUp,
  Wallet,
  WifiOff,
} from 'lucide-react';
import { apiGet, apiSend, errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { DeleteHoldingModal, HoldingFormSheet, ScreenshotImportSheet } from '../components/PortfolioDialogs';
import {
  fmtChangeAmount,
  fmtClock,
  fmtPercent,
  fmtPlainPercent,
  fmtPrice,
  fmtQuantity,
  fmtShortDate,
  heldDuration,
  toneClass,
} from '../format';
import { toast } from '../toast';
import type { Holding, PortfolioHoldingRow, PortfolioOverviewResponse } from '../types';

const ALLOC_COLORS = ['#5bd8ff', '#21e39b', '#f5b84a', '#a78bfa', '#ff8fab', '#60a5fa', '#fb923c', '#34d399', '#e879f9', '#facc15'];
const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.\-=^]{0,18}$/;

function allocColor(index: number): string {
  return ALLOC_COLORS[index % ALLOC_COLORS.length];
}

function unitWord(symbol: string, quantity: number): string {
  const single = Math.abs(quantity - 1) < 1e-9;
  if (symbol.endsWith('-USD')) return single ? 'coin' : 'coins';
  return single ? 'share' : 'shares';
}

function toHolding(row: PortfolioHoldingRow): Holding {
  return {
    id: row.id,
    symbol: row.symbol,
    quantity: row.quantity,
    buyPrice: row.buyPrice,
    buyDate: row.buyDate,
    note: row.note,
    broker: row.broker,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export default function PortfolioPage() {
  const { streamerMode } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [overview, setOverview] = useState<PortfolioOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editingHolding, setEditingHolding] = useState<Holding | null>(null);
  const [formSymbol, setFormSymbol] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Holding | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const overviewRef = useRef<PortfolioOverviewResponse | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async (mode: 'initial' | 'poll' | 'refresh' = 'poll') => {
    if (streamerMode) return;
    const seq = ++requestSeqRef.current;
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    try {
      const next = await apiGet<PortfolioOverviewResponse>('/api/portfolio/overview');
      if (seq !== requestSeqRef.current) return;
      overviewRef.current = next;
      setOverview(next);
      setError(null);
      setLiveError(null);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      const message = errorMessage(err);
      if (!overviewRef.current) setError(message);
      else setLiveError(message);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [streamerMode]);

  useEffect(() => {
    if (streamerMode) {
      requestSeqRef.current += 1;
      overviewRef.current = null;
      setOverview(null);
      setError(null);
      setLiveError(null);
      setLoading(false);
      setRefreshing(false);
      setFormOpen(false);
      setEditingHolding(null);
      setFormSymbol('');
      setDeleteOpen(false);
      setDeleteTarget(null);
      setImportOpen(false);
      return undefined;
    }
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
  }, [load, streamerMode]);

  // "Add to portfolio" on a stock page links here with ?add=SYMBOL.
  useEffect(() => {
    const raw = (searchParams.get('add') || '').trim();
    if (!raw) return;
    const symbol = raw.toUpperCase();
    setEditingHolding(null);
    setFormSymbol(SYMBOL_PATTERN.test(symbol) ? symbol : '');
    setFormOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete('add');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const openAdd = (symbol = '') => {
    setEditingHolding(null);
    setFormSymbol(symbol);
    setFormOpen(true);
  };

  const openEdit = (row: PortfolioHoldingRow) => {
    setEditingHolding(toHolding(row));
    setFormSymbol('');
    setFormOpen(true);
  };

  const openDelete = (row: PortfolioHoldingRow) => {
    setDeleteTarget(toHolding(row));
    setDeleteOpen(true);
  };

  const rows = overview?.holdings || [];
  const summary = overview?.summary || null;
  // Group the allocation bar and legend by symbol (several lots of one symbol share one color and segment).
  const symbolAlloc = useMemo(() => {
    const order: string[] = [];
    const totals = new Map<string, number>();
    for (const row of rows) {
      if (!row.priceAvailable || row.allocationPercent === null || row.allocationPercent <= 0) continue;
      if (!totals.has(row.symbol)) {
        order.push(row.symbol);
        totals.set(row.symbol, 0);
      }
      totals.set(row.symbol, (totals.get(row.symbol) || 0) + row.allocationPercent);
    }
    const colors = new Map<string, string>();
    order.forEach((symbol, index) => colors.set(symbol, allocColor(index)));
    return { entries: order.map((symbol) => ({ symbol, percent: totals.get(symbol) || 0 })), colors };
  }, [rows]);
  const colorFor = (symbol: string) => symbolAlloc.colors.get(symbol) || allocColor(0);
  const legendRows = symbolAlloc.entries.slice(0, 4);
  const moreAlloc = symbolAlloc.entries.length - legendRows.length;

  return (
    <div className="page portfolio-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">YOUR MONEY</p>
          <h1>Portfolio</h1>
        </div>
      </section>

      {streamerMode ? (
        <div className="state-card streamer-placeholder" role="status" aria-label="Streamer mode is on">
          <div className="state-icon accent">
            <EyeOff size={24} />
          </div>
          <h2>Streamer mode is on</h2>
          <p>
            Your portfolio is hidden on screen. Holdings, values and profit figures are not shown or sent to this page
            while streamer mode is on.
          </p>
          <Link to="/settings" className="btn btn-secondary">
            <Settings size={16} /> Open Settings
          </Link>
        </div>
      ) : (
        <>
      <div className="portfolio-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => openAdd()}>
          <Plus size={16} strokeWidth={2.4} /> Add holding
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setImportOpen(true)}>
          <ImageUp size={15} /> Import from screenshot
        </button>
      </div>
      <p className="privacy-line privacy-line-page">
        <ShieldCheck size={13} aria-hidden="true" />
        <span>The screenshot is only used to read the rows and is not saved.</span>
      </p>

      {liveError && overview && (
        <div className="status-banner warning" role="status">
          <WifiOff size={15} />
          <span>Live updates paused. {liveError}</span>
          <button type="button" className="text-btn" onClick={() => void load('refresh')}>
            Retry
          </button>
        </div>
      )}

      {loading && !overview ? (
        <div className="portfolio-skeleton" aria-label="Loading portfolio">
          <div className="card portfolio-summary">
            <div className="skeleton skeleton-line w-30" />
            <div className="skeleton skeleton-line w-60 huge" />
            <div className="skeleton skeleton-line w-50" />
            <div className="skeleton skeleton-line w-90 tall" />
          </div>
          {[0, 1].map((item) => (
            <div className="card holding-card" key={item}>
              <div className="skeleton skeleton-line w-40 tall" />
              <div className="skeleton skeleton-line w-70" />
              <div className="skeleton skeleton-line w-90 tall" />
            </div>
          ))}
        </div>
      ) : error && !overview ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>Your portfolio is not loading</h2>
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
      ) : overview && summary && rows.length === 0 ? (
        <div className="state-card portfolio-empty">
          <div className="state-icon accent">
            <Wallet size={24} />
          </div>
          <h2>No holdings yet</h2>
          <p>
            Add what you own to see your live value, profit or loss, today&apos;s change, and where your money sits.
            You can also import the rows from a screenshot of your portfolio.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => openAdd()}>
            <Plus size={16} /> Add holding
          </button>
        </div>
      ) : overview && summary ? (
        <>
          <section className="card portfolio-summary" aria-label="Portfolio summary">
            <p className="section-kicker">TOTAL VALUE</p>
            <div className="portfolio-value-row">
              <strong className="portfolio-total">{fmtPrice(summary.totalCurrentValue)}</strong>
            </div>
            <p className={`portfolio-today ${toneClass(summary.todayChange)}`}>
              {summary.todayChange > 0 ? (
                <TrendingUp size={14} aria-hidden="true" />
              ) : summary.todayChange < 0 ? (
                <TrendingDown size={14} aria-hidden="true" />
              ) : (
                <Minus size={14} aria-hidden="true" />
              )}
              <span>
                {fmtChangeAmount(summary.todayChange)} ({fmtPercent(summary.todayChangePercent)}) today
              </span>
            </p>

            <div className="portfolio-stats">
              <div className="portfolio-stat">
                <span>Invested</span>
                <strong>{fmtPrice(summary.totalInvested)}</strong>
              </div>
              <div className="portfolio-stat">
                <span>Profit / loss</span>
                <strong className={toneClass(summary.totalProfitLoss)}>
                  {fmtChangeAmount(summary.totalProfitLoss)}
                  <em className={toneClass(summary.totalProfitLossPercent)}>{fmtPercent(summary.totalProfitLossPercent)}</em>
                </strong>
              </div>
              <div className="portfolio-stat">
                <span>Holdings</span>
                <strong>{summary.holdingCount}</strong>
              </div>
            </div>

            {symbolAlloc.entries.length > 0 && (
              <div className="alloc-block">
                <div className="alloc-head">
                  <span>Where your money sits</span>
                  <span>Share of value</span>
                </div>
                <div className="alloc-bar" role="img" aria-label="Allocation by symbol">
                  {symbolAlloc.entries.map((entry) => (
                    <span
                      key={entry.symbol}
                      className="alloc-seg"
                      style={{ width: `${entry.percent}%`, background: colorFor(entry.symbol) }}
                      title={`${entry.symbol} ${fmtPlainPercent(entry.percent, 1)}`}
                    />
                  ))}
                </div>
                <div className="alloc-legend">
                  {legendRows.map((entry) => (
                    <span className="alloc-legend-item" key={entry.symbol}>
                      <i aria-hidden="true" style={{ background: colorFor(entry.symbol) }} />
                      <strong>{entry.symbol}</strong>
                      <span>{fmtPlainPercent(entry.percent, 1)}</span>
                    </span>
                  ))}
                  {moreAlloc > 0 && <span className="alloc-legend-more">+{moreAlloc} more</span>}
                </div>
              </div>
            )}

            {summary.excludedCount > 0 && (
              <p className="portfolio-excluded" role="status">
                <Info size={14} aria-hidden="true" />
                <span>
                  {summary.excludedCount} {summary.excludedCount === 1 ? 'holding is' : 'holdings are'} left out of the
                  totals: {(overview.missing || []).map((item) => item.symbol).join(', ')} (no price right now).
                </span>
              </p>
            )}

            <p className="portfolio-live-line">
              <span className="live-dot" aria-hidden="true" />
              Prices update every 5 seconds · Not financial advice.
            </p>
          </section>

          <div className="list-head portfolio-list-head">
            <div className="list-title">
              <span>Holdings</span>
              <span className="count-pill">{summary.holdingCount}</span>
            </div>
            <div className="list-status">
              <span className="updated-text">Updated {fmtClock(overview.updatedAt)}</span>
              <button
                type="button"
                className="icon-btn subtle"
                onClick={() => void load('refresh')}
                aria-label="Refresh prices now"
                disabled={refreshing}
              >
                <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
              </button>
            </div>
          </div>

          <div className="holdings-list">
            {rows.map((row) => {
              const tone = toneClass(row.profitLoss);
              const held = heldDuration(row.buyDate);
              return (
                <article className={`card holding-card ${row.priceAvailable ? `tone-${tone}` : 'no-price'}`} key={row.id}>
                  <div className="holding-head">
                    <div className="holding-title">
                      <span className="holding-dot" style={{ background: colorFor(row.symbol) }} aria-hidden="true" />
                      <div className="holding-title-copy">
                        <div className="holding-symbol-line">
                          {row.priceAvailable ? (
                            <Link to={`/stock/${encodeURIComponent(row.symbol)}`} className="holding-symbol">
                              {row.symbol}
                            </Link>
                          ) : (
                            <span className="holding-symbol">{row.symbol}</span>
                          )}
                          {row.priceAvailable && (
                            <span className={`change-pill ${toneClass(row.changePercent)}`}>
                              {toneClass(row.changePercent) === 'up' ? (
                                <TrendingUp size={12} strokeWidth={2.2} />
                              ) : toneClass(row.changePercent) === 'down' ? (
                                <TrendingDown size={12} strokeWidth={2.2} />
                              ) : (
                                <Minus size={12} strokeWidth={2.2} />
                              )}
                              {fmtPercent(row.changePercent)}
                            </span>
                          )}
                        </div>
                        <span className="holding-name">{row.name}</span>
                      </div>
                    </div>
                    <div className="holding-tools">
                      <button
                        type="button"
                        className="icon-btn subtle"
                        onClick={() => openEdit(row)}
                        aria-label={`Edit ${row.symbol} holding`}
                        title="Edit holding"
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn subtle danger"
                        onClick={() => openDelete(row)}
                        aria-label={`Delete ${row.symbol} holding`}
                        title="Remove holding"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  <p className="holding-meta">
                    <strong>{fmtQuantity(row.quantity)}</strong> {unitWord(row.symbol, row.quantity)} · bought at{' '}
                    <strong>{fmtPrice(row.buyPrice)}</strong>
                  </p>
                  <p className="holding-held">
                    Bought {fmtShortDate(row.buyDate)}
                    {held ? ` · ${held}` : ''}
                  </p>

                  {row.priceAvailable ? (
                    <>
                      <div className="holding-stats">
                        <div className="holding-stat">
                          <span>Current price</span>
                          <strong>{fmtPrice(row.price)}</strong>
                        </div>
                        <div className="holding-stat">
                          <span>Current value</span>
                          <strong>{fmtPrice(row.currentValue)}</strong>
                        </div>
                        <div className="holding-stat">
                          <span>Profit / loss</span>
                          <strong className={toneClass(row.profitLoss)}>
                            {fmtChangeAmount(row.profitLoss)}
                            <em className={toneClass(row.profitLossPercent)}>{fmtPercent(row.profitLossPercent)}</em>
                          </strong>
                        </div>
                        <div className="holding-stat">
                          <span>Today</span>
                          <strong className={toneClass(row.todayChange)}>{fmtChangeAmount(row.todayChange)}</strong>
                        </div>
                      </div>
                      <div className="holding-alloc">
                        <div className="holding-alloc-head">
                          <span>Share of portfolio</span>
                          <strong>{fmtPlainPercent(row.allocationPercent, 1)}</strong>
                        </div>
                        <div className="holding-alloc-track">
                          <span
                            style={{
                              width: `${Math.max(2, Math.min(100, row.allocationPercent || 0))}%`,
                              background: colorFor(row.symbol),
                            }}
                          />
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="holding-missing" role="status">
                      <WifiOff size={16} aria-hidden="true" />
                      <div>
                        <strong>No price right now</strong>
                        <span>This holding is left out of the totals. Your quantity and buy price are kept.</span>
                      </div>
                    </div>
                  )}

                  {(row.broker || row.note) && (
                    <p className="holding-note">{[row.broker, row.note].filter(Boolean).join(' · ')}</p>
                  )}
                </article>
              );
            })}
          </div>
        </>
      ) : null}

      <p className="page-footnote">
        Live prices come from the same source as your watchlist (Yahoo Finance, with CNBC as a backup) and update every
        5 seconds. Values are shown in USD. For information only — not financial advice.
      </p>

      <HoldingFormSheet
        open={formOpen}
        holding={editingHolding}
        initialSymbol={formSymbol}
        onClose={() => {
          setFormOpen(false);
          setEditingHolding(null);
          setFormSymbol('');
        }}
        onSaved={async () => {
          await load('refresh');
        }}
      />

      <DeleteHoldingModal
        open={deleteOpen}
        holding={deleteTarget}
        onClose={() => {
          setDeleteOpen(false);
          setDeleteTarget(null);
        }}
        onConfirm={async (holding) => {
          await apiSend(`/api/portfolio/${encodeURIComponent(holding.id)}`, 'DELETE');
          toast(`${holding.symbol} removed from your portfolio`, 'info');
          await load('refresh');
        }}
      />

      <ScreenshotImportSheet
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={async () => {
          await load('refresh');
        }}
      />
        </>
      )}
    </div>
  );
}
