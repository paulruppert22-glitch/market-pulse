import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, ImageUp, Loader2, Plus, ShieldCheck, Trash2, WifiOff, X } from 'lucide-react';
import { apiSend, apiUpload, errorMessage } from '../api';
import {
  dateIsValidIso,
  fmtPrice,
  fmtQuantity,
  fmtShortDate,
  localTodayString,
  parseDecimalInput,
} from '../format';
import { useBodyLock, useEscape } from '../hooks';
import { toast } from '../toast';
import type {
  Holding,
  HoldingInputMode,
  HoldingMutationResponse,
  ScreenshotImportResponse,
  ScreenshotRow,
} from '../types';

const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.\-=^]{0,18}$/;
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;

function trimmedNumber(value: number, digits = 8): string {
  return String(Number(value.toFixed(digits)));
}

// ---------------------------------------------------------------------------
// Add / edit holding sheet
// ---------------------------------------------------------------------------
interface HoldingFormSheetProps {
  open: boolean;
  holding: Holding | null;
  initialSymbol?: string;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

export function HoldingFormSheet({ open, holding, initialSymbol = '', onClose, onSaved }: HoldingFormSheetProps) {
  const [symbol, setSymbol] = useState('');
  const [mode, setMode] = useState<HoldingInputMode>('shares');
  const [quantity, setQuantity] = useState('');
  const [amount, setAmount] = useState('');
  const [buyPrice, setBuyPrice] = useState('');
  const [buyDate, setBuyDate] = useState(localTodayString());
  const [note, setNote] = useState('');
  const [broker, setBroker] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const symbolRef = useRef<HTMLInputElement>(null);
  const today = localTodayString();

  useBodyLock(open);
  useEscape(() => {
    if (!submitting) onClose();
  }, open);

  useEffect(() => {
    if (!open) return undefined;
    setSymbol(holding?.symbol || initialSymbol || '');
    setMode('shares');
    setQuantity(holding ? trimmedNumber(holding.quantity) : '');
    setAmount(holding ? trimmedNumber(holding.quantity * holding.buyPrice, 2) : '');
    setBuyPrice(holding ? trimmedNumber(holding.buyPrice, 6) : '');
    setBuyDate(holding?.buyDate || localTodayString());
    setNote(holding?.note || '');
    setBroker(holding?.broker || '');
    setError(null);
    setSubmitting(false);
    const timer = window.setTimeout(() => symbolRef.current?.focus(), 180);
    return () => window.clearTimeout(timer);
    // Reset only when the sheet opens; the fields must not clear while the user is typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const switchMode = (next: HoldingInputMode) => {
    if (next === mode) return;
    if (next === 'amount') {
      if (!amount.trim()) {
        const q = parseDecimalInput(quantity);
        const p = parseDecimalInput(buyPrice);
        if (q && p) setAmount(trimmedNumber(q * p, 2));
      }
    } else if (!quantity.trim()) {
      const a = parseDecimalInput(amount);
      const p = parseDecimalInput(buyPrice);
      if (a && p) setQuantity(trimmedNumber(a / p, 8));
    }
    setMode(next);
    setError(null);
  };

  const priceValue = parseDecimalInput(buyPrice);
  const amountValue = mode === 'amount' ? parseDecimalInput(amount) : null;
  const quantityValue = mode === 'shares' ? parseDecimalInput(quantity) : null;
  let preview: string | null = null;
  if (mode === 'amount' && priceValue && priceValue > 0 && amountValue && amountValue > 0) {
    preview = `You get ${fmtQuantity(amountValue / priceValue)} shares or coins at ${fmtPrice(priceValue)} each.`;
  } else if (mode === 'shares' && priceValue && priceValue > 0 && quantityValue && quantityValue > 0) {
    preview = `Total invested: ${fmtPrice(quantityValue * priceValue)}.`;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    try {
      const sym = symbol.trim().toUpperCase();
      if (!sym) throw new Error('Enter a ticker symbol.');
      if (!SYMBOL_PATTERN.test(sym)) throw new Error('Enter a valid ticker symbol, like AAPL, SPY, or BTC-USD.');
      const price = parseDecimalInput(buyPrice);
      if (price === null || price <= 0) throw new Error('Enter a buy price per share greater than 0.');
      const payload: Record<string, unknown> = {
        symbol: sym,
        mode,
        buyPrice: buyPrice.trim(),
        buyDate,
        note: note.trim(),
        broker: broker.trim(),
      };
      if (mode === 'shares') {
        const q = parseDecimalInput(quantity);
        if (q === null || q <= 0) throw new Error('Enter a quantity greater than 0.');
        payload.quantity = quantity.trim();
      } else {
        const a = parseDecimalInput(amount);
        if (a === null || a <= 0) throw new Error('Enter the amount you invested, greater than 0.');
        payload.amount = amount.trim();
      }
      if (!buyDate) throw new Error('Enter a buy date.');
      if (!dateIsValidIso(buyDate)) throw new Error('Enter a valid buy date.');
      if (buyDate > today) throw new Error('Buy date cannot be in the future.');

      setSubmitting(true);
      setError(null);
      if (holding) {
        await apiSend<HoldingMutationResponse>(`/api/portfolio/${encodeURIComponent(holding.id)}`, 'PUT', payload);
        toast(`Holding updated for ${sym}`, 'success');
      } else {
        await apiSend<HoldingMutationResponse>('/api/portfolio', 'POST', payload);
        toast(`${sym} added to your portfolio`, 'success');
      }
      await onSaved();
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
      <div className="sheet modal-sheet holding-sheet" role="dialog" aria-modal="true" aria-labelledby="holding-form-title">
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <p className="eyebrow">PORTFOLIO</p>
            <h2 id="holding-form-title">{holding ? 'Edit holding' : 'Add holding'}</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close holding form"
            disabled={submitting}
          >
            <X size={20} />
          </button>
        </div>

        <form className="alert-form holding-form" onSubmit={handleSubmit} noValidate>
          <div className="form-field">
            <label htmlFor="holding-symbol">Symbol</label>
            <input
              id="holding-symbol"
              ref={symbolRef}
              type="text"
              value={symbol}
              onChange={(event) => {
                setSymbol(event.target.value.toUpperCase());
                if (error) setError(null);
              }}
              placeholder="e.g. AAPL, SPY, BTC-USD"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={20}
              disabled={submitting}
            />
          </div>

          <div className="form-field">
            <span className="form-label" id="holding-mode-label">
              How do you want to enter it?
            </span>
            <div className="mode-switch" role="tablist" aria-labelledby="holding-mode-label">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'shares'}
                className={`mode-option ${mode === 'shares' ? 'active' : ''}`}
                onClick={() => switchMode('shares')}
                disabled={submitting}
              >
                Shares
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'amount'}
                className={`mode-option ${mode === 'amount' ? 'active' : ''}`}
                onClick={() => switchMode('amount')}
                disabled={submitting}
              >
                Amount invested
              </button>
            </div>
          </div>

          <div className="holding-form-grid">
            {mode === 'shares' ? (
              <div className="form-field">
                <label htmlFor="holding-quantity">Quantity</label>
                <input
                  id="holding-quantity"
                  type="text"
                  inputMode="decimal"
                  value={quantity}
                  onChange={(event) => {
                    setQuantity(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="e.g. 2.38095"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={submitting}
                />
              </div>
            ) : (
              <div className="form-field">
                <label htmlFor="holding-amount">Amount invested (USD)</label>
                <div className="input-affix-wrap">
                  <span className="input-affix prefix">$</span>
                  <input
                    id="holding-amount"
                    type="text"
                    inputMode="decimal"
                    value={amount}
                    onChange={(event) => {
                      setAmount(event.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="e.g. 500.00"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={submitting}
                  />
                </div>
              </div>
            )}
            <div className="form-field">
              <label htmlFor="holding-buy-price">Buy price (USD)</label>
              <div className="input-affix-wrap">
                <span className="input-affix prefix">$</span>
                <input
                  id="holding-buy-price"
                  type="text"
                  inputMode="decimal"
                  value={buyPrice}
                  onChange={(event) => {
                    setBuyPrice(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="e.g. 210.00"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={submitting}
                />
              </div>
            </div>
          </div>
          <p className="field-hint holding-calc" aria-live="polite">
            {preview || 'Buy price is for one share or coin, in USD.'}
          </p>

          <div className="form-field">
            <label htmlFor="holding-buy-date">Buy date</label>
            <input
              id="holding-buy-date"
              type="date"
              value={buyDate}
              max={today}
              onChange={(event) => {
                setBuyDate(event.target.value);
                if (error) setError(null);
              }}
              disabled={submitting}
            />
          </div>

          <div className="holding-optional-grid">
            <div className="form-field">
              <label htmlFor="holding-broker">Broker (optional)</label>
              <input
                id="holding-broker"
                type="text"
                value={broker}
                onChange={(event) => setBroker(event.target.value)}
                placeholder="e.g. Trade Republic"
                maxLength={80}
                autoComplete="off"
                disabled={submitting}
              />
            </div>
            <div className="form-field">
              <label htmlFor="holding-note">Note (optional)</label>
              <input
                id="holding-note"
                type="text"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="e.g. Long term"
                maxLength={200}
                autoComplete="off"
                disabled={submitting}
              />
            </div>
          </div>

          {error && (
            <div className="inline-error" role="alert">
              {error}
            </div>
          )}

          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? <Loader2 size={16} className="spin" /> : null}
              {submitting ? 'Saving…' : holding ? 'Save changes' : 'Add holding'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}

// ---------------------------------------------------------------------------
// Delete holding confirm
// ---------------------------------------------------------------------------
interface DeleteHoldingModalProps {
  open: boolean;
  holding: Holding | null;
  onClose: () => void;
  onConfirm: (holding: Holding) => Promise<void>;
}

export function DeleteHoldingModal({ open, holding, onClose, onConfirm }: DeleteHoldingModalProps) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useBodyLock(open);
  useEscape(() => {
    if (!submitting) onClose();
  }, open);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
  }, [open]);

  const handleConfirm = async () => {
    if (submitting || !holding) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(holding);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open || !holding) return null;
  const single = Math.abs(holding.quantity - 1) < 1e-9;
  const unit = holding.symbol.endsWith('-USD') ? (single ? 'coin' : 'coins') : single ? 'share' : 'shares';

  const modal = (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="sheet modal-sheet confirm-sheet"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-holding-title"
      >
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <p className="eyebrow">PORTFOLIO</p>
            <h2 id="delete-holding-title">Remove holding?</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close remove dialog"
            disabled={submitting}
          >
            <X size={20} />
          </button>
        </div>

        <p className="confirm-copy">
          Remove <strong>{holding.symbol}</strong> from your portfolio? This deletes this lot:{' '}
          {fmtQuantity(holding.quantity)} {unit} bought at {fmtPrice(holding.buyPrice)} on {fmtShortDate(holding.buyDate)}.
        </p>

        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="button" className="btn btn-danger" onClick={() => void handleConfirm()} disabled={submitting}>
            {submitting ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />}
            Remove holding
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}

// ---------------------------------------------------------------------------
// Import from a portfolio screenshot
// ---------------------------------------------------------------------------
interface EditableRow {
  key: string;
  selected: boolean;
  symbol: string;
  name: string;
  quantity: string;
  buyPrice: string;
  buyDate: string;
  rawText: string;
}

let rowKeySeq = 0;
function newRowKey(): string {
  rowKeySeq += 1;
  return `row-${rowKeySeq}`;
}

function numberToInput(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function rowFieldIssues(row: EditableRow, today: string): { fields: string[]; messages: string[] } {
  const fields: string[] = [];
  const messages: string[] = [];
  if (!SYMBOL_PATTERN.test(row.symbol.trim().toUpperCase())) {
    fields.push('Symbol');
    messages.push('enter a valid ticker symbol like AAPL or BTC-USD');
  }
  const quantity = parseDecimalInput(row.quantity);
  if (quantity === null || quantity <= 0) {
    fields.push('Quantity');
    messages.push('enter a quantity greater than 0');
  }
  const price = parseDecimalInput(row.buyPrice);
  if (price === null || price <= 0) {
    fields.push('Buy price');
    messages.push('enter a buy price greater than 0');
  }
  if (!row.buyDate) {
    fields.push('Buy date');
    messages.push('enter a buy date');
  } else if (!dateIsValidIso(row.buyDate)) {
    fields.push('Buy date');
    messages.push('enter a valid buy date');
  } else if (row.buyDate > today) {
    fields.push('Buy date');
    messages.push('buy date cannot be in the future');
  }
  return { fields, messages };
}

interface ScreenshotImportSheetProps {
  open: boolean;
  onClose: () => void;
  onImported: () => void | Promise<void>;
}

export function ScreenshotImportSheet({ open, onClose, onImported }: ScreenshotImportSheetProps) {
  const [status, setStatus] = useState<'idle' | 'reading' | 'ready' | 'empty' | 'error'>('idle');
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [rawText, setRawText] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef(0);
  const today = localTodayString();

  useBodyLock(open);
  useEscape(() => {
    if (!submitting) onClose();
  }, open);

  useEffect(() => {
    if (!open) return;
    sessionRef.current += 1;
    setStatus('idle');
    setRows([]);
    setRawText('');
    setMessage(null);
    setError(null);
    setFileName('');
    setShowRaw(false);
    setSubmitting(false);
  }, [open]);

  const handleFile = async (file: File | null) => {
    if (!file) return;
    const type = (file.type || '').toLowerCase();
    const isPng = type === 'image/png' || (!type && /\.png$/i.test(file.name));
    const isJpg = type === 'image/jpeg' || type === 'image/jpg' || (!type && /\.jpe?g$/i.test(file.name));
    if (!isPng && !isJpg) {
      setError('Choose a PNG or JPG screenshot.');
      return;
    }
    if (file.size > MAX_SCREENSHOT_BYTES) {
      setError('That image is too large. Use a PNG or JPG screenshot up to 10 MB.');
      return;
    }
    const session = sessionRef.current + 1;
    sessionRef.current = session;
    setFileName(file.name);
    setStatus('reading');
    setError(null);
    setRows([]);
    setRawText('');
    setMessage(null);
    setShowRaw(false);
    try {
      const response = await apiUpload<ScreenshotImportResponse>(
        '/api/portfolio/import/screenshot',
        file,
        isPng ? 'image/png' : 'image/jpeg'
      );
      if (session !== sessionRef.current) return;
      setRawText(response.rawText || '');
      setMessage(response.message || null);
      const editable: EditableRow[] = (response.rows || []).map((row: ScreenshotRow) => ({
        key: newRowKey(),
        selected: true,
        symbol: row.symbol || '',
        name: row.name || '',
        quantity: numberToInput(row.quantity),
        buyPrice: numberToInput(row.buyPrice),
        buyDate: row.buyDate || '',
        rawText: row.rawText || '',
      }));
      setRows(editable);
      setStatus(editable.length ? 'ready' : 'empty');
    } catch (err) {
      if (session !== sessionRef.current) return;
      setError(errorMessage(err));
      setStatus('error');
    }
  };

  const updateRow = (key: string, patch: Partial<EditableRow>) => {
    setRows((previous) => previous.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    if (error) setError(null);
  };

  const removeRow = (key: string) => {
    setRows((previous) => previous.filter((row) => row.key !== key));
    if (error) setError(null);
  };

  const addBlankRow = () => {
    setRows((previous) => [
      ...previous,
      { key: newRowKey(), selected: true, symbol: '', name: '', quantity: '', buyPrice: '', buyDate: '', rawText: '' },
    ]);
    setStatus('ready');
    setError(null);
  };

  const openPicker = () => {
    if (submitting) return;
    inputRef.current?.click();
  };

  const handleSubmit = async () => {
    if (submitting) return;
    const chosen = rows.filter((row) => row.selected);
    if (!chosen.length) {
      setError('Select at least one row to add.');
      return;
    }
    const payload: { symbol: string; quantity: number; buyPrice: number; buyDate: string }[] = [];
    for (const row of chosen) {
      const index = rows.findIndex((item) => item.key === row.key);
      const issues = rowFieldIssues(row, today);
      if (issues.messages.length) {
        setError(`Row ${index + 1}: ${issues.messages[0]}.`);
        return;
      }
      payload.push({
        symbol: row.symbol.trim().toUpperCase(),
        quantity: parseDecimalInput(row.quantity) as number,
        buyPrice: parseDecimalInput(row.buyPrice) as number,
        buyDate: row.buyDate,
      });
    }
    setSubmitting(true);
    setError(null);
    try {
      const response = await apiSend<{ added: number }>('/api/portfolio/import', 'POST', { rows: payload });
      const added = response.added ?? payload.length;
      toast(`${added} ${added === 1 ? 'holding' : 'holdings'} added to your portfolio`, 'success');
      await onImported();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const selectedCount = rows.filter((row) => row.selected).length;
  const validSelectedCount = rows.filter(
    (row) => row.selected && rowFieldIssues(row, today).messages.length === 0
  ).length;

  const rawToggle =
    rawText || status === 'empty' ? (
      <button
        type="button"
        className="import-raw-toggle"
        onClick={() => setShowRaw((value) => !value)}
        aria-expanded={showRaw}
      >
        {showRaw ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        {showRaw ? 'Hide what I read' : 'Show what I read'}
      </button>
    ) : null;

  const rawPanel = showRaw ? (
    <pre className="import-raw" aria-label="Text read from the screenshot">
      {rawText || 'No text was read from the image.'}
    </pre>
  ) : null;

  const modal = (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="sheet modal-sheet import-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-sheet-title"
        aria-busy={status === 'reading' || submitting}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <p className="eyebrow">PORTFOLIO</p>
            <h2 id="import-sheet-title">Import from screenshot</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close import dialog" disabled={submitting}>
            <X size={20} />
          </button>
        </div>

        <input
          ref={inputRef}
          id="portfolio-screenshot-input"
          className="visually-hidden-file"
          type="file"
          accept="image/png,image/jpeg"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const file = event.target.files?.[0] || null;
            event.target.value = '';
            void handleFile(file);
          }}
        />

        {status === 'idle' ? (
          <div className="import-pick">
            <span className="import-pick-icon" aria-hidden="true">
              <ImageUp size={24} />
            </span>
            <p className="import-pick-title">Pick a screenshot or photo of your portfolio</p>
            <p className="import-pick-copy">
              PNG or JPG, up to 10 MB. Works with common brokers such as Trade Republic, Scalable Capital and
              Robinhood, and with general tables.
            </p>
            <button type="button" className="btn btn-primary" onClick={openPicker}>
              <ImageUp size={16} /> Choose screenshot
            </button>
          </div>
        ) : (
          <div className="import-file-row">
            <span className="import-file-name" title={fileName}>
              {fileName || 'Screenshot'}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={openPicker}
              disabled={status === 'reading' || submitting}
            >
              Choose another
            </button>
          </div>
        )}

        <p className="privacy-line">
          <ShieldCheck size={13} aria-hidden="true" />
          <span>The screenshot is only used to read the rows and is not saved.</span>
        </p>

        {error && status !== 'error' && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}

        {status === 'reading' && (
          <div className="import-loading" role="status">
            <Loader2 size={22} className="spin" />
            <div>
              <strong>Reading screenshot…</strong>
              <span>This can take a few seconds. Keep this sheet open.</span>
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="import-failed" role="alert">
            <span className="import-failed-icon" aria-hidden="true">
              <WifiOff size={20} />
            </span>
            <strong>We could not read this screenshot.</strong>
            <p>{error || 'Try again or enter the holdings by hand.'}</p>
            <div className="import-failed-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={openPicker}>
                Try another screenshot
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={addBlankRow}>
                <Plus size={14} /> Add row by hand
              </button>
            </div>
            {rawToggle}
            {rawPanel}
          </div>
        )}

        {status === 'empty' && (
          <div className="import-empty">
            <span className="import-failed-icon" aria-hidden="true">
              <ImageUp size={20} />
            </span>
            <strong>We could not read any holdings from this screenshot.</strong>
            <p>{message || 'Enter the holdings by hand instead.'}</p>
            <div className="import-failed-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={addBlankRow}>
                <Plus size={14} /> Add rows by hand
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={openPicker}>
                Try another screenshot
              </button>
            </div>
            {rawToggle}
            {rawPanel}
          </div>
        )}

        {status === 'ready' && (
          <>
            <p className="import-intro">
              Check the rows we found. Fix any value, remove wrong rows, or add missing ones. Nothing is added until
              you tap <strong>Add to portfolio</strong>.
            </p>

            {rows.length === 0 ? (
              <div className="import-empty">
                <strong>No rows selected.</strong>
                <p>Add a row by hand or choose another screenshot.</p>
              </div>
            ) : (
              <div className="import-rows">
                {rows.map((row, index) => {
                  const issues = rowFieldIssues(row, today);
                  const showIssues = row.selected && issues.fields.length > 0;
                  const showFound = row.name && row.name.trim().toLowerCase() !== row.symbol.trim().toLowerCase();
                  const idBase = `import-${row.key}`;
                  return (
                    <div className={`import-row ${row.selected ? '' : 'is-off'}`} key={row.key}>
                      <div className="import-row-head">
                        <label className="import-check">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            onChange={(event) => updateRow(row.key, { selected: event.target.checked })}
                            aria-label={`Include row ${index + 1}`}
                          />
                          <span>Row {index + 1}</span>
                        </label>
                        {showFound && <span className="import-row-found">Found: {row.name}</span>}
                        <button
                          type="button"
                          className="icon-btn subtle danger import-row-remove"
                          onClick={() => removeRow(row.key)}
                          aria-label={`Remove row ${index + 1}`}
                          title="Remove row"
                        >
                          <X size={16} />
                        </button>
                      </div>

                      <div className="import-row-grid">
                        <div className="form-field">
                          <label htmlFor={`${idBase}-symbol`}>Symbol</label>
                          <input
                            id={`${idBase}-symbol`}
                            type="text"
                            value={row.symbol}
                            onChange={(event) => updateRow(row.key, { symbol: event.target.value.toUpperCase() })}
                            placeholder="e.g. AAPL"
                            autoComplete="off"
                            autoCapitalize="characters"
                            spellCheck={false}
                            maxLength={20}
                            disabled={!row.selected}
                          />
                        </div>
                        <div className="form-field">
                          <label htmlFor={`${idBase}-quantity`}>Quantity</label>
                          <input
                            id={`${idBase}-quantity`}
                            type="text"
                            inputMode="decimal"
                            value={row.quantity}
                            onChange={(event) => updateRow(row.key, { quantity: event.target.value })}
                            placeholder="e.g. 2.38"
                            autoComplete="off"
                            spellCheck={false}
                            disabled={!row.selected}
                          />
                        </div>
                        <div className="form-field">
                          <label htmlFor={`${idBase}-price`}>Buy price (USD)</label>
                          <input
                            id={`${idBase}-price`}
                            type="text"
                            inputMode="decimal"
                            value={row.buyPrice}
                            onChange={(event) => updateRow(row.key, { buyPrice: event.target.value })}
                            placeholder="e.g. 210.00"
                            autoComplete="off"
                            spellCheck={false}
                            disabled={!row.selected}
                          />
                        </div>
                        <div className="form-field">
                          <label htmlFor={`${idBase}-date`}>Buy date</label>
                          <input
                            id={`${idBase}-date`}
                            type="date"
                            value={row.buyDate}
                            max={today}
                            onChange={(event) => updateRow(row.key, { buyDate: event.target.value })}
                            disabled={!row.selected}
                          />
                        </div>
                      </div>

                      {showIssues && (
                        <p className="import-row-issues" role="status">
                          Needs: {issues.fields.join(', ')}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="import-tools">
              <button type="button" className="btn btn-ghost btn-sm" onClick={addBlankRow} disabled={submitting}>
                <Plus size={15} /> Add row
              </button>
              {rawToggle}
            </div>
            {rawPanel}

            {error && (
              <div className="inline-error" role="alert">
                {error}
              </div>
            )}

            {selectedCount > validSelectedCount && (
              <p className="import-submit-hint">
                {selectedCount - validSelectedCount === 1
                  ? '1 selected row needs a value filled in or unchecked.'
                  : `${selectedCount - validSelectedCount} selected rows need a value filled in or unchecked.`}
              </p>
            )}

            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleSubmit()}
                disabled={submitting || selectedCount === 0}
              >
                {submitting ? <Loader2 size={16} className="spin" /> : null}
                {submitting ? 'Adding…' : 'Add to portfolio'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
