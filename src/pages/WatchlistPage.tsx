import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpDown,
  Loader2,
  Minus,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  TrendingDown,
  TrendingUp,
  WifiOff,
} from 'lucide-react';
import { apiGet, apiSend, errorMessage } from '../api';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { AddTickerSheet } from '../components/AddTickerSheet';
import { Sparkline } from '../components/Sparkline';
import { DeleteWatchlistModal, WatchlistNameModal, WatchlistPrioritySheet } from '../components/WatchlistDialogs';
import { fmtClock, fmtNumber, fmtPercent, fmtPrice, toneClass } from '../format';
import { toast } from '../toast';
import { useWatchlists } from '../WatchlistContext';
import type { WatchlistItem, WatchlistResponse } from '../types';

function marketPillClass(state: string | undefined): string {
  if (!state) return 'is-loading';
  if (/open/i.test(state) || state === '24/7') return 'is-open';
  if (/pre-market|after hours/i.test(state)) return 'is-extended';
  return 'is-closed';
}

export default function WatchlistPage() {
  const {
    watchlists,
    selectedId,
    selected,
    loading: listsLoading,
    error: listsError,
    selectWatchlist,
    refreshWatchlists,
    syncWatchlists,
    createWatchlist,
    renameWatchlist,
    deleteWatchlist,
    reorderWatchlists,
  } = useWatchlists();

  const [data, setData] = useState<WatchlistResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [priorityOpen, setPriorityOpen] = useState(false);

  const dataRef = useRef<WatchlistResponse | null>(null);
  const requestSeqRef = useRef(0);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(
    async (targetId: string, mode: 'initial' | 'refresh' | 'poll' = 'poll') => {
      const seq = ++requestSeqRef.current;
      if (mode === 'initial') setLoading(true);
      if (mode === 'refresh') setRefreshing(true);
      try {
        const next = await apiGet<WatchlistResponse>(
          `/api/watchlist?watchlistId=${encodeURIComponent(targetId)}`
        );
        if (seq !== requestSeqRef.current) return;
        dataRef.current = next;
        setData(next);
        setError(null);
        setLiveError(
          next.quotes.length === 0 && next.failed.length > 0
            ? 'Market data is temporarily unavailable. Retrying…'
            : null
        );
        if (next.watchlists) syncWatchlists(next.watchlists);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        const message = errorMessage(err);
        if (!dataRef.current) setError(message);
        else setLiveError(message);
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [syncWatchlists]
  );

  useEffect(() => {
    if (!selectedId) return undefined;
    dataRef.current = null;
    setData(null);
    setError(null);
    setLiveError(null);
    setLoading(true);
    setRefreshing(false);
    setEditMode(false);
    setAddOpen(false);
    setMenuOpen(false);
    setRenameOpen(false);
    setDeleteOpen(false);
    setPriorityOpen(false);

    void load(selectedId, 'initial');
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(selectedId, 'poll');
    }, 5000);
    const onVisible = () => {
      if (!document.hidden) void load(selectedId, 'poll');
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [selectedId, load]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const handleRemove = async (symbol: string) => {
    if (removing || !selectedId) return;
    const targetId = selectedId;
    setRemoving(symbol);
    try {
      const response = await apiSend<{ removed: boolean; watchlists: WatchlistItem[] }>(
        `/api/watchlists/${encodeURIComponent(targetId)}/symbols/${encodeURIComponent(symbol)}`,
        'DELETE'
      );
      if (response.watchlists) syncWatchlists(response.watchlists);
      setData((previous) => {
        if (!previous || previous.watchlist?.id !== targetId) return previous;
        const next: WatchlistResponse = {
          ...previous,
          symbols: previous.symbols.filter((item) => item !== symbol),
          quotes: previous.quotes.filter((item) => item.symbol !== symbol),
          failed: previous.failed.filter((item) => item.symbol !== symbol),
        };
        dataRef.current = next;
        return next;
      });
      toast(`${symbol} removed from ${selected?.name || 'watchlist'}`, 'info');
      void load(targetId, 'poll');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setRemoving(null);
    }
  };

  const currentData = data && selectedId && data.watchlist?.id === selectedId ? data : null;
  const state = currentData?.marketState;
  const symbols = currentData?.symbols || [];
  const quoteMap = new Map((currentData?.quotes || []).map((quote) => [quote.symbol, quote]));
  const showSkeleton = (loading || listsLoading) && !currentData;
  const pageError = listsError && !selectedId ? listsError : error;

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
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setAddOpen(true)}
            disabled={!selectedId}
          >
            <Plus size={16} strokeWidth={2.4} /> Add
          </button>
        </div>
      </section>

      {watchlists.length > 0 && (
        <p className="priority-line">
          <Star size={11} aria-hidden="true" />
          <span>
            Top priority: <strong>{watchlists[0].name}</strong>
          </span>
        </p>
      )}

      {watchlists.length > 0 && (
        <div className="watchlist-switcher">
          <div className="watchlist-chips" role="tablist" aria-label="Switch watchlist">
            {watchlists.map((list) => {
              const active = list.id === selectedId;
              return (
                <button
                  key={list.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`list-chip ${active ? 'active' : ''}`}
                  onClick={() => selectWatchlist(list.id)}
                  title={list.name}
                >
                  <span className="list-chip-name">{list.name}</span>
                  <span className="list-chip-count">{list.symbols.length}</span>
                </button>
              );
            })}
          </div>
          <div className="watchlist-tools" ref={menuRef}>
            <button
              type="button"
              className="icon-btn list-tool-btn"
              onClick={() => {
                setMenuOpen(false);
                setCreateOpen(true);
              }}
              aria-label="New watchlist"
              title="New watchlist"
            >
              <Plus size={18} strokeWidth={2.2} />
            </button>
            <button
              type="button"
              className={`icon-btn list-tool-btn ${menuOpen ? 'is-active' : ''}`}
              onClick={() => setMenuOpen((value) => !value)}
              aria-label={`Options for ${selected?.name || 'current watchlist'}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={!selected}
              title="List options and priority"
            >
              <MoreHorizontal size={19} />
            </button>
            {menuOpen && selected && (
              <div className="watchlist-menu" role="menu" aria-label={`Options for ${selected.name}`}>
                <button
                  type="button"
                  role="menuitem"
                  className="watchlist-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    setPriorityOpen(true);
                  }}
                >
                  <ArrowUpDown size={15} /> Change priority
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="watchlist-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    setRenameOpen(true);
                  }}
                >
                  <Pencil size={15} /> Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="watchlist-menu-item danger"
                  onClick={() => {
                    setMenuOpen(false);
                    setDeleteOpen(true);
                  }}
                  disabled={watchlists.length <= 1}
                >
                  <Trash2 size={15} /> Delete
                </button>
                {watchlists.length <= 1 && <p className="watchlist-menu-note">Keep at least one list.</p>}
              </div>
            )}
          </div>
        </div>
      )}

      {showSkeleton ? (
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
      ) : pageError && !currentData ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>Market data is not loading</h2>
          <p>{pageError}</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setError(null);
              setLoading(true);
              void refreshWatchlists().then((lists) => {
                const id = selectedId || lists?.[0]?.id;
                if (id) void load(id, 'initial');
              });
            }}
          >
            <RefreshCw size={16} /> Try again
          </button>
        </div>
      ) : currentData ? (
        <>
          {liveError && (
            <div className="status-banner warning" role="status">
              <WifiOff size={15} />
              <span>Live updates paused. {liveError}</span>
              <button type="button" className="text-btn" onClick={() => selectedId && void load(selectedId, 'refresh')}>
                Retry
              </button>
            </div>
          )}

          {currentData.indices.length > 0 && (
            <div className="index-strip" aria-label="Market indices">
              {currentData.indices.map((index) => {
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
              <span className="updated-text">Updated {fmtClock(currentData.updatedAt)}</span>
              <button
                type="button"
                className="icon-btn subtle"
                onClick={() => selectedId && void load(selectedId, 'refresh')}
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
              <h2>This watchlist is empty</h2>
              <p>Add stocks, ETFs, indices, or crypto to {selected?.name || 'this watchlist'} to track live prices and analysis.</p>
              <button type="button" className="btn btn-primary" onClick={() => setAddOpen(true)} disabled={!selectedId}>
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
                        <button type="button" className="text-btn" onClick={() => selectedId && void load(selectedId, 'refresh')}>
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
                          aria-label={`Remove ${quote.symbol} from ${selected?.name || 'watchlist'}`}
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
        watchlistId={selectedId}
        watchlistName={selected?.name}
        onAdded={() => {
          setEditMode(false);
          if (selectedId) void load(selectedId, 'poll');
        }}
      />

      <WatchlistPrioritySheet
        open={priorityOpen}
        lists={watchlists}
        onClose={() => setPriorityOpen(false)}
        onReorder={async (ids) => {
          await reorderWatchlists(ids);
        }}
      />

      <WatchlistNameModal
        open={createOpen}
        mode="create"
        onClose={() => setCreateOpen(false)}
        onSubmit={async (name) => {
          await createWatchlist(name);
          toast(`Created "${name}"`, 'success');
        }}
      />

      {selected && (
        <WatchlistNameModal
          open={renameOpen}
          mode="rename"
          initialName={selected.name}
          onClose={() => setRenameOpen(false)}
          onSubmit={async (name) => {
            await renameWatchlist(selected.id, name);
            toast(`Renamed to "${name}"`, 'success');
          }}
        />
      )}

      {selected && (
        <DeleteWatchlistModal
          open={deleteOpen}
          name={selected.name}
          tickerCount={selected.symbols.length}
          onClose={() => setDeleteOpen(false)}
          onConfirm={async () => {
            const deletedName = selected.name;
            await deleteWatchlist(selected.id);
            toast(`Deleted "${deletedName}"`, 'info');
          }}
        />
      )}
    </div>
  );
}
