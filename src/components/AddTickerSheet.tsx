import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Check, Compass, ExternalLink, Loader2, Plus, Search, TriangleAlert, X } from 'lucide-react';
import { apiGet, apiSend, errorMessage } from '../api';
import { useBodyLock, useEscape } from '../hooks';
import { toast } from '../toast';
import { useWatchlists } from '../WatchlistContext';
import type { DiscoveryResponse, SearchResult, WatchlistItem } from '../types';

interface AddTickerSheetProps {
  open: boolean;
  onClose: () => void;
  existingSymbols: string[];
  watchlistId?: string | null;
  watchlistName?: string;
  onAdded: (symbol: string) => void | Promise<void>;
}

const POPULAR = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'GOOGL', 'META', 'SPY', 'QQQ', 'BTC-USD', 'ETH-USD'];

let discoveryCache: DiscoveryResponse | null = null;

type IdeaTab = 'popular' | 'browse';

export function AddTickerSheet({
  open,
  onClose,
  existingSymbols,
  watchlistId = null,
  watchlistName = '',
  onAdded,
}: AddTickerSheetProps) {
  const { syncWatchlists } = useWatchlists();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [addingSymbol, setAddingSymbol] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ideaTab, setIdeaTab] = useState<IdeaTab>('popular');
  const [discovery, setDiscovery] = useState<DiscoveryResponse | null>(discoveryCache);
  const [discoveryLoading, setDiscoveryLoading] = useState(false);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [discoveryAttempt, setDiscoveryAttempt] = useState(0);
  const [locallyAdded, setLocallyAdded] = useState<Set<string>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);

  useBodyLock(open);
  useEscape(() => {
    if (!addingSymbol) onClose();
  }, open);

  useEffect(() => {
    if (!open) return undefined;
    setQuery('');
    setResults([]);
    setError(null);
    setSearching(false);
    setAddingSymbol(null);
    setLocallyAdded(new Set());
    setDiscoveryError(null);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 180);
    return () => window.clearTimeout(focusTimer);
  }, [open]);

  // Load the Browse list once per session and keep it for the next sheet open.
  useEffect(() => {
    if (!open || discovery) return undefined;
    let cancelled = false;
    setDiscoveryLoading(true);
    apiGet<DiscoveryResponse>('/api/discovery')
      .then((data) => {
        if (cancelled) return;
        discoveryCache = data;
        setDiscovery(data);
        setDiscoveryError(null);
      })
      .catch((err) => {
        if (!cancelled) setDiscoveryError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setDiscoveryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, discovery, discoveryAttempt]);

  useEffect(() => {
    if (!open) return undefined;
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const data = await apiGet<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`);
        if (cancelled) return;
        setResults(data.results || []);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setResults([]);
        setError(errorMessage(err));
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, open]);

  const existingSet = new Set(
    [...existingSymbols, ...Array.from(locallyAdded)].map((item) => item.toUpperCase())
  );
  const targetName = watchlistName || 'your watchlist';

  const handleAdd = async (rawSymbol: string, { keepOpen = false }: { keepOpen?: boolean } = {}) => {
    if (addingSymbol) return;
    const symbol = rawSymbol.trim().toUpperCase();
    if (!symbol) return;
    if (existingSet.has(symbol)) {
      toast(`${symbol} is already in ${targetName}.`, 'info');
      return;
    }
    setAddingSymbol(symbol);
    setError(null);
    try {
      const path = watchlistId
        ? `/api/watchlists/${encodeURIComponent(watchlistId)}/symbols`
        : '/api/watchlist';
      const response = await apiSend<{ added: boolean; symbols: string[]; watchlists?: WatchlistItem[] }>(
        path,
        'POST',
        { symbol }
      );
      if (response.watchlists) syncWatchlists(response.watchlists);
      setLocallyAdded((previous) => new Set(previous).add(symbol));
      toast(`${symbol} added to ${watchlistName || 'watchlist'}`, 'success');
      await onAdded(symbol);
      if (!keepOpen) onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAddingSymbol(null);
    }
  };

  if (!open) return null;

  const trimmed = query.trim();
  const canDirectAdd = /^[A-Za-z0-9^][A-Za-z0-9.\-=^]{0,18}$/.test(trimmed);
  const browseCount = discovery
    ? discovery.groups.reduce((total, group) => total + group.items.length, 0)
    : null;

  const sheet = (
    <div
      className="modal-backdrop sheet-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !addingSymbol) onClose();
      }}
    >
      <div className="sheet add-sheet" role="dialog" aria-modal="true" aria-labelledby="add-ticker-title">
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <p className="eyebrow">WATCHLIST</p>
            <h2 id="add-ticker-title">Add a ticker</h2>
            {watchlistName && (
              <p className="add-sheet-target">
                Adding to <strong>{watchlistName}</strong>
              </p>
            )}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close search" disabled={Boolean(addingSymbol)}>
            <X size={20} />
          </button>
        </div>

        <div className="search-field">
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              const firstAvailable = results.find((item) => !existingSet.has(item.symbol.toUpperCase()));
              if (firstAvailable) void handleAdd(firstAvailable.symbol);
              else if (trimmed && canDirectAdd) void handleAdd(trimmed);
            }}
            placeholder="Search a name or symbol"
            aria-label="Search stocks by name or symbol"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
          {query && (
            <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="Clear search">
              <X size={15} />
            </button>
          )}
        </div>

        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}

        {!trimmed ? (
          <>
            <div className="segmented add-sheet-tabs" role="tablist" aria-label="Add ticker ideas">
              <button
                type="button"
                role="tab"
                aria-selected={ideaTab === 'popular'}
                className={`segment-btn ${ideaTab === 'popular' ? 'active' : ''}`}
                onClick={() => setIdeaTab('popular')}
              >
                Popular
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={ideaTab === 'browse'}
                className={`segment-btn ${ideaTab === 'browse' ? 'active' : ''}`}
                onClick={() => setIdeaTab('browse')}
              >
                <Compass size={14} aria-hidden="true" />
                Browse
                {browseCount !== null && <span className="segment-count">{browseCount}</span>}
              </button>
            </div>

            {ideaTab === 'popular' ? (
              <div className="popular-block">
                <p className="section-kicker">POPULAR TICKERS</p>
                <div className="chip-grid">
                  {POPULAR.map((symbol) => {
                    const added = existingSet.has(symbol);
                    const busy = addingSymbol === symbol;
                    return (
                      <button
                        key={symbol}
                        type="button"
                        className={`ticker-chip-btn ${added ? 'is-added' : ''}`}
                        onClick={() => void handleAdd(symbol)}
                        disabled={Boolean(addingSymbol)}
                      >
                        {busy ? <Loader2 size={13} className="spin" /> : added ? <Check size={13} /> : <Plus size={13} />}
                        {symbol}
                      </button>
                    );
                  })}
                </div>
                <p className="sheet-note">
                  Search by company name or ticker. You can also add stocks, ETFs, indices and crypto
                  {watchlistName ? ` to ${watchlistName}` : ''}.
                </p>
              </div>
            ) : (
              <div className="discovery-block">
                {discoveryLoading && !discovery && (
                  <div className="search-loading">
                    <Loader2 size={18} className="spin" />
                    <span>Loading the Browse list…</span>
                  </div>
                )}

                {discoveryError && !discovery && (
                  <div className="state-card error-card discovery-error">
                    <p>{discoveryError}</p>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setDiscoveryError(null);
                        setDiscoveryAttempt((value) => value + 1);
                      }}
                    >
                      Try again
                    </button>
                  </div>
                )}

                {discovery && (
                  <div className="discovery-list">
                    {discovery.groups.map((group) => (
                      <section className="discovery-group" key={group.id} aria-labelledby={`discovery-${group.id}`}>
                        <h3 id={`discovery-${group.id}`} className="discovery-group-title">
                          {group.title}
                        </h3>
                        {group.intro && <p className="discovery-group-intro">{group.intro}</p>}
                        {group.warning && (
                          <div className="discovery-warning" role="note">
                            <TriangleAlert size={15} aria-hidden="true" />
                            <span>{group.warning}</span>
                          </div>
                        )}
                        <div className="discovery-items">
                          {group.items.map((item) => {
                            const added = existingSet.has(item.symbol);
                            const busy = addingSymbol === item.symbol;
                            return (
                              <button
                                key={item.symbol}
                                type="button"
                                className={`discovery-row ${added ? 'is-added' : ''}`}
                                onClick={() => void handleAdd(item.symbol, { keepOpen: true })}
                                disabled={Boolean(addingSymbol)}
                                aria-label={
                                  added
                                    ? `${item.label} (${item.symbol}) is in ${targetName}`
                                    : `Add ${item.label} (${item.symbol}) to ${targetName}`
                                }
                              >
                                <span className="discovery-text">
                                  <span className="discovery-name">
                                    <strong>{item.label}</strong>{' '}
                                    <span className="discovery-ticker">({item.symbol})</span>
                                  </span>
                                  <span className="discovery-desc">{item.description}</span>
                                </span>
                                <span className="discovery-side" aria-hidden="true">
                                  {busy ? (
                                    <Loader2 size={17} className="spin" />
                                  ) : added ? (
                                    <>
                                      <Check size={15} />
                                      <span>Added</span>
                                    </>
                                  ) : (
                                    <>
                                      <Plus size={16} />
                                      <span>Add</span>
                                    </>
                                  )}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    ))}
                    <p className="sheet-note discovery-footnote">
                      Tap a fund to add it to {targetName}. You can add more than one. Search by name or ticker at any
                      time. These funds are not financial advice.
                    </p>
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="search-results" aria-live="polite">
            {searching && results.length === 0 && (
              <div className="search-loading">
                <Loader2 size={18} className="spin" />
                <span>Searching markets…</span>
              </div>
            )}
            {!searching && results.length === 0 && canDirectAdd && !error && (
              <div className="search-row-wrap">
                <button
                  type="button"
                  className="search-row direct-add"
                  onClick={() => void handleAdd(trimmed)}
                  disabled={Boolean(addingSymbol)}
                >
                  <span className="search-row-symbol">
                    <strong>{trimmed.toUpperCase()}</strong>
                    <span>Add by symbol</span>
                  </span>
                  {addingSymbol === trimmed.toUpperCase() ? (
                    <Loader2 size={18} className="spin" />
                  ) : (
                    <Plus size={18} />
                  )}
                </button>
                <Link
                  to={`/stock/${encodeURIComponent(trimmed.toUpperCase())}`}
                  className="search-open-link"
                  aria-label={`Open ${trimmed.toUpperCase()} stock page`}
                  title={`Open ${trimmed.toUpperCase()} stock page`}
                  onClick={onClose}
                >
                  <ExternalLink size={16} />
                </Link>
              </div>
            )}
            {!searching && results.length === 0 && !canDirectAdd && !error && (
              <div className="search-empty">
                No matches for “{trimmed}”. Try a company name or ticker symbol.
              </div>
            )}
            {results.map((item) => {
              const added = existingSet.has(item.symbol.toUpperCase());
              const busy = addingSymbol === item.symbol.toUpperCase();
              return (
                <div className="search-row-wrap" key={`${item.symbol}-${item.exchange}-${item.type}`}>
                  <button
                    type="button"
                    className={`search-row ${added ? 'is-added' : ''}`}
                    onClick={() => void handleAdd(item.symbol)}
                    disabled={Boolean(addingSymbol)}
                  >
                    <span className="search-row-symbol">
                      <strong>{item.symbol}</strong>
                      <span>{item.name}</span>
                    </span>
                    <span className="search-row-side">
                      <span className="search-row-meta">
                        {item.typeLabel}
                        {item.exchange ? ` · ${item.exchange}` : ''}
                      </span>
                      {busy ? (
                        <Loader2 size={18} className="spin" />
                      ) : added ? (
                        <span className="added-mark">
                          <Check size={15} /> Added
                        </span>
                      ) : (
                        <span className="add-mark">
                          <Plus size={17} />
                        </span>
                      )}
                    </span>
                  </button>
                  <Link
                    to={`/stock/${encodeURIComponent(item.symbol)}`}
                    className="search-open-link"
                    aria-label={`Open ${item.symbol} stock page`}
                    title={`Open ${item.symbol} stock page without adding it`}
                    onClick={onClose}
                  >
                    <ExternalLink size={16} />
                  </Link>
                </div>
              );
            })}
            {results.length > 0 && (
              <p className="sheet-note search-open-note">
                Tap a row to add it, or tap the arrow to open the stock page without adding it to a watchlist.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return createPortal(sheet, document.body);
}
