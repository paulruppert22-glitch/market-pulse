import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { BellPlus, Loader2, X } from 'lucide-react';
import { apiGet, errorMessage } from '../api';
import { useAlerts } from '../AlertsContext';
import { ALERT_TYPE_OPTIONS, alertTypeOption, fmtPrice } from '../format';
import { useBodyLock, useEscape } from '../hooks';
import { toast } from '../toast';
import type { AlertType, WatchlistResponse, WatchlistsResponse } from '../types';

interface AlertModalProps {
  open: boolean;
  onClose: () => void;
  symbols?: string[];
  initialSymbol?: string;
  lockSymbol?: boolean;
  priceHint?: number | null;
}

const PERCENT_TYPES: AlertType[] = ['percent_up', 'percent_down'];

function roundSuggested(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value >= 1) return value.toFixed(2);
  return String(Number(value.toPrecision(4)));
}

function suggestedValue(type: AlertType, price: number | null | undefined): string {
  if (type === 'signal_change') return '';
  if (PERCENT_TYPES.includes(type)) return '3';
  if (!price || !Number.isFinite(price)) return '';
  if (type === 'price_above') return roundSuggested(price * 1.03);
  return roundSuggested(price * 0.97);
}

export function AlertModal({ open, onClose, symbols, initialSymbol, lockSymbol = false, priceHint = null }: AlertModalProps) {
  const { createAlert } = useAlerts();
  const [options, setOptions] = useState<string[]>([]);
  const [priceMap, setPriceMap] = useState<Record<string, number>>({});
  const [symbol, setSymbol] = useState('');
  const [type, setType] = useState<AlertType>('price_above');
  const [value, setValue] = useState('');
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const propsRef = useRef({ symbols, initialSymbol, priceHint });
  propsRef.current = { symbols, initialSymbol, priceHint };

  useBodyLock(open);
  useEscape(() => {
    if (!submitting) onClose();
  }, open);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setError(null);
    setSubmitting(false);
    setType('price_above');
    setOptions([]);
    setPriceMap({});
    setSymbol('');

    const initialType: AlertType = 'price_above';
    const { symbols: initialSymbols, initialSymbol: preferredSymbol, priceHint: initialPrice } = propsRef.current;

    if (initialSymbols && initialSymbols.length > 0) {
      const normalized = initialSymbols.map((item) => item.toUpperCase());
      const first = (preferredSymbol && normalized.includes(preferredSymbol.toUpperCase()) ? preferredSymbol.toUpperCase() : normalized[0]) || '';
      const map: Record<string, number> = {};
      if (first && initialPrice && Number.isFinite(initialPrice)) map[first] = initialPrice;
      setOptions(normalized);
      setPriceMap(map);
      setSymbol(first);
      setValue(suggestedValue(initialType, initialPrice));
      setLoadingOptions(false);
      return undefined;
    }

    setLoadingOptions(true);
    const loadWatchlistOptions = async () => {
      const { watchlists } = await apiGet<WatchlistsResponse>('/api/watchlists');
      const lists = watchlists?.length ? watchlists : [{ id: '', name: '', symbols: [] }];
      // Alerts are account-wide, so offer tickers from every watchlist, in list order.
      const responses = await Promise.all(
        lists.map((list) =>
          list.id
            ? apiGet<WatchlistResponse>(`/api/watchlist?watchlistId=${encodeURIComponent(list.id)}`)
            : apiGet<WatchlistResponse>('/api/watchlist')
        )
      );
      const list: string[] = [];
      const seen = new Set<string>();
      const map: Record<string, number> = {};
      for (const data of responses) {
        for (const item of data.symbols || []) {
          const clean = String(item).toUpperCase();
          if (!seen.has(clean)) {
            seen.add(clean);
            list.push(clean);
          }
        }
        for (const quote of data.quotes || []) {
          map[quote.symbol.toUpperCase()] = quote.price;
        }
      }
      return { list, map };
    };
    loadWatchlistOptions()
      .then(({ list, map }) => {
        if (cancelled) return;
        setOptions(list);
        setPriceMap(map);
        const first =
          preferredSymbol && list.includes(preferredSymbol.toUpperCase())
            ? preferredSymbol.toUpperCase()
            : list[0] || '';
        setSymbol(first);
        const hint = initialPrice && Number.isFinite(initialPrice) ? initialPrice : first ? map[first] : null;
        setValue(suggestedValue(initialType, hint));
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingOptions(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const selectedPrice = useMemo(() => {
    if (priceHint && symbol && symbol === initialSymbol?.toUpperCase()) return priceHint;
    return priceMap[symbol] ?? null;
  }, [priceHint, priceMap, symbol, initialSymbol]);

  const currentOption = alertTypeOption(type);

  const handleSymbolChange = (nextSymbol: string) => {
    setSymbol(nextSymbol);
    setValue(suggestedValue(type, priceMap[nextSymbol] ?? (nextSymbol === initialSymbol?.toUpperCase() ? priceHint : null)));
    setError(null);
  };

  const handleTypeChange = (nextType: AlertType) => {
    setType(nextType);
    setValue(suggestedValue(nextType, selectedPrice));
    setError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const cleanSymbol = symbol.trim().toUpperCase();
    if (!cleanSymbol) {
      setError('Choose a ticker from your watchlist.');
      return;
    }
    let numericValue: number | null = null;
    if (currentOption.needsValue) {
      numericValue = Number(value);
      if (!value.trim() || !Number.isFinite(numericValue) || numericValue <= 0) {
        setError('Enter a number above zero.');
        return;
      }
      if (PERCENT_TYPES.includes(type) && numericValue > 100) {
        setError('A daily percent move must be between 0 and 100.');
        return;
      }
    }
    setSubmitting(true);
    try {
      await createAlert({ symbol: cleanSymbol, type, value: numericValue });
      toast(`Alert created for ${cleanSymbol}`, 'success');
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const modal = (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div className="sheet modal-sheet" role="dialog" aria-modal="true" aria-labelledby="alert-modal-title">
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <p className="eyebrow">PRICE &amp; SIGNAL ALERTS</p>
            <h2 id="alert-modal-title">New alert</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close alert form" disabled={submitting}>
            <X size={20} />
          </button>
        </div>

        {loadingOptions ? (
          <div className="modal-loading">
            <Loader2 size={20} className="spin" />
            <span>Loading your watchlists…</span>
          </div>
        ) : options.length === 0 && !error ? (
          <div className="modal-empty">
            <p>Your watchlists are empty. Add a ticker first, then create an alert.</p>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        ) : (
          <form className="alert-form" onSubmit={handleSubmit}>
            <div className="form-field">
              <label htmlFor="alert-symbol">Ticker</label>
              <select
                id="alert-symbol"
                value={symbol}
                onChange={(event) => handleSymbolChange(event.target.value)}
                disabled={lockSymbol || options.length <= 1 || submitting}
              >
                {options.map((item) => (
                  <option key={item} value={item}>
                    {item}
                    {priceMap[item] != null ? ` · ${fmtPrice(priceMap[item])}` : ''}
                  </option>
                ))}
              </select>
              {selectedPrice != null && (
                <p className="field-hint">
                  Current price: <strong>{fmtPrice(selectedPrice)}</strong>
                  {type !== 'signal_change' && PERCENT_TYPES.includes(type) ? '' : ''}
                </p>
              )}
            </div>

            <div className="form-field">
              <label htmlFor="alert-type">Condition</label>
              <select
                id="alert-type"
                value={type}
                onChange={(event) => handleTypeChange(event.target.value as AlertType)}
                disabled={submitting}
              >
                {ALERT_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="field-hint">{currentOption.helper}</p>
            </div>

            {currentOption.needsValue && (
              <div className="form-field">
                <label htmlFor="alert-value">{currentOption.valueLabel}</label>
                <div className="input-affix-wrap">
                  {currentOption.valuePrefix && <span className="input-affix prefix">{currentOption.valuePrefix}</span>}
                  <input
                    id="alert-value"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="0"
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    placeholder={type === 'price_above' || type === 'price_below' ? '0.00' : '3'}
                    disabled={submitting}
                    required
                  />
                  {currentOption.valueSuffix && <span className="input-affix suffix">{currentOption.valueSuffix}</span>}
                </div>
              </div>
            )}

            {type === 'signal_change' && (
              <div className="signal-note">
                <BellPlus size={17} aria-hidden="true" />
                <p>
                  The alert stays active. It fires each time the analysis moves to a different signal.
                  {symbol && priceMap[symbol] != null ? '' : ''}
                </p>
              </div>
            )}

            {error && (
              <div className="inline-error" role="alert">
                {error}
              </div>
            )}

            <button type="submit" className="btn btn-primary btn-full" disabled={submitting || !symbol}>
              {submitting ? (
                <>
                  <Loader2 size={17} className="spin" /> Creating alert…
                </>
              ) : (
                <>
                  <BellPlus size={17} /> Create alert
                </>
              )}
            </button>
            <p className="form-footnote">The server checks alerts every 12 seconds, even when no browser is open.</p>
          </form>
        )}
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
