import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Loader2, Trash2, X } from 'lucide-react';
import { errorMessage } from '../api';
import { useBodyLock, useEscape } from '../hooks';
import type { WatchlistItem } from '../types';

interface WatchlistNameModalProps {
  open: boolean;
  mode: 'create' | 'rename';
  initialName?: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}

export function WatchlistNameModal({ open, mode, initialName = '', onClose, onSubmit }: WatchlistNameModalProps) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = mode === 'create' ? 'new-watchlist-title' : 'rename-watchlist-title';

  useBodyLock(open);
  useEscape(() => {
    if (!submitting) onClose();
  }, open);

  useEffect(() => {
    if (!open) return undefined;
    setName(initialName);
    setError(null);
    setSubmitting(false);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 180);
    return () => window.clearTimeout(timer);
    // Reset only when the dialog opens. Renaming the selected list while the request is saving must not clear the form state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const clean = name.trim();
    if (!clean) {
      setError('Enter a watchlist name.');
      return;
    }
    if (clean.length > 40) {
      setError('Watchlist names must be 40 characters or less.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(clean);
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
      <div className="sheet modal-sheet watchlist-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <p className="eyebrow">WATCHLISTS</p>
            <h2 id={titleId}>{mode === 'create' ? 'New watchlist' : 'Rename watchlist'}</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={mode === 'create' ? 'Close new watchlist dialog' : 'Close rename dialog'}
            disabled={submitting}
          >
            <X size={20} />
          </button>
        </div>

        <form className="alert-form watchlist-form" onSubmit={handleSubmit}>
          <div className="form-field">
            <label htmlFor="watchlist-name-input">List name</label>
            <input
              id="watchlist-name-input"
              ref={inputRef}
              type="text"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError(null);
              }}
              maxLength={40}
              placeholder="e.g. Tech, Dividends, Long term"
              autoComplete="off"
              autoCapitalize="words"
              enterKeyHint="done"
              spellCheck={false}
              disabled={submitting}
            />
            <p className="field-hint">{name.trim().length}/40 characters</p>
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
            <button type="submit" className="btn btn-primary" disabled={submitting || !name.trim()}>
              {submitting ? <Loader2 size={16} className="spin" /> : null}
              {mode === 'create' ? 'Create list' : 'Save name'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}

interface WatchlistPrioritySheetProps {
  open: boolean;
  lists: WatchlistItem[];
  onClose: () => void;
  onReorder: (ids: string[]) => Promise<void>;
}

export function WatchlistPrioritySheet({ open, lists, onClose, onReorder }: WatchlistPrioritySheetProps) {
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useBodyLock(open);
  useEscape(() => {
    if (!savingId) onClose();
  }, open);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSavingId(null);
  }, [open]);

  const move = async (index: number, direction: -1 | 1) => {
    if (savingId) return;
    const target = index + direction;
    if (target < 0 || target >= lists.length) return;
    const ids = lists.map((list) => list.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    setSavingId(lists[index].id);
    setError(null);
    try {
      await onReorder(ids);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingId(null);
    }
  };

  if (!open) return null;

  const modal = (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !savingId) onClose();
      }}
    >
      <div
        className="sheet modal-sheet priority-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="priority-title"
        aria-busy={Boolean(savingId)}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <p className="eyebrow">WATCHLISTS</p>
            <h2 id="priority-title">Watchlist priority</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close priority dialog"
            disabled={Boolean(savingId)}
          >
            <X size={20} />
          </button>
        </div>

        <p className="priority-copy">
          The top list is most important and gets the most news. Use the arrows to move a list up or down.
        </p>

        {savingId && (
          <p className="priority-saving" role="status">
            <Loader2 size={12} className="spin" /> Saving priority…
          </p>
        )}

        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}

        <ol className="priority-list">
          {lists.map((list, index) => (
            <li className="priority-row" key={list.id}>
              <span className="priority-rank" aria-hidden="true">
                {index + 1}
              </span>
              <span className="priority-info">
                <span className="priority-name">{list.name}</span>
                <span className="priority-meta">
                  {index === 0 ? 'Top priority · ' : ''}
                  {list.symbols.length} {list.symbols.length === 1 ? 'ticker' : 'tickers'}
                </span>
              </span>
              <span className="priority-actions">
                <button
                  type="button"
                  className="priority-move"
                  onClick={() => void move(index, -1)}
                  disabled={index === 0 || Boolean(savingId)}
                  aria-label={`Move ${list.name} up`}
                  title="Move up"
                >
                  <ArrowUp size={17} />
                </button>
                <button
                  type="button"
                  className="priority-move"
                  onClick={() => void move(index, 1)}
                  disabled={index === lists.length - 1 || Boolean(savingId)}
                  aria-label={`Move ${list.name} down`}
                  title="Move down"
                >
                  <ArrowDown size={17} />
                </button>
              </span>
            </li>
          ))}
        </ol>

        <div className="dialog-actions">
          <button type="button" className="btn btn-primary" onClick={onClose} disabled={Boolean(savingId)}>
            Done
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}

interface DeleteWatchlistModalProps {
  open: boolean;
  name: string;
  tickerCount: number;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function DeleteWatchlistModal({ open, name, tickerCount, onClose, onConfirm }: DeleteWatchlistModalProps) {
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
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const text = tickerCount === 0 ? 'has no tickers' : tickerCount === 1 ? 'removes its 1 ticker' : `removes its ${tickerCount} tickers`;

  const modal = (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div className="sheet modal-sheet confirm-sheet" role="alertdialog" aria-modal="true" aria-labelledby="delete-watchlist-title">
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <p className="eyebrow">WATCHLISTS</p>
            <h2 id="delete-watchlist-title">Delete watchlist?</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close delete dialog" disabled={submitting}>
            <X size={20} />
          </button>
        </div>

        <p className="confirm-copy">
          Delete <strong>{name}</strong>? This {text} from the list. Your alerts are kept.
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
            Delete list
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
