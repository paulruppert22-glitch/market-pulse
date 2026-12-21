import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { apiGet, apiSend, errorMessage } from './api';
import { useAuth } from './AuthContext';
import type { WatchlistItem, WatchlistsResponse } from './types';

interface WatchlistContextValue {
  watchlists: WatchlistItem[];
  selectedId: string | null;
  selected: WatchlistItem | null;
  loading: boolean;
  error: string | null;
  selectWatchlist: (id: string) => void;
  refreshWatchlists: () => Promise<WatchlistItem[] | null>;
  syncWatchlists: (lists: WatchlistItem[], preferredId?: string | null) => void;
  createWatchlist: (name: string) => Promise<WatchlistItem>;
  renameWatchlist: (id: string, name: string) => Promise<WatchlistItem>;
  deleteWatchlist: (id: string) => Promise<void>;
  reorderWatchlists: (ids: string[]) => Promise<WatchlistItem[]>;
}

const WatchlistContext = createContext<WatchlistContextValue | null>(null);

function storageKey(userId: string) {
  return `mp_selected_watchlist_${userId}`;
}

function readStoredSelection(userId: string): string | null {
  if (!userId) return null;
  try {
    return window.localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

function writeStoredSelection(userId: string, id: string | null) {
  if (!userId) return;
  try {
    if (id) window.localStorage.setItem(storageKey(userId), id);
    else window.localStorage.removeItem(storageKey(userId));
  } catch {
    // Local storage can be blocked in private mode. The choice still lasts for this visit.
  }
}

export function WatchlistProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id || '';
  const [watchlists, setWatchlistsState] = useState<WatchlistItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(() => readStoredSelection(userId));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const watchlistsRef = useRef<WatchlistItem[]>([]);
  const selectedRef = useRef<string | null>(selectedId);
  watchlistsRef.current = watchlists;
  selectedRef.current = selectedId;

  const choose = useCallback(
    (lists: WatchlistItem[], preferredId?: string | null) => {
      const wanted = preferredId === undefined ? selectedRef.current : preferredId;
      let nextId: string | null = null;
      if (wanted && lists.some((list) => list.id === wanted)) {
        nextId = wanted;
      } else {
        const stored = readStoredSelection(userId);
        if (stored && lists.some((list) => list.id === stored)) nextId = stored;
        else nextId = lists[0]?.id ?? null;
      }
      selectedRef.current = nextId;
      writeStoredSelection(userId, nextId);
      setSelectedId(nextId);
      return nextId;
    },
    [userId]
  );

  const syncWatchlists = useCallback(
    (lists: WatchlistItem[], preferredId?: string | null) => {
      const clean = Array.isArray(lists) ? lists : [];
      watchlistsRef.current = clean;
      setWatchlistsState(clean);
      choose(clean, preferredId);
      setError(null);
      setLoading(false);
    },
    [choose]
  );

  const refreshWatchlists = useCallback(async (): Promise<WatchlistItem[] | null> => {
    try {
      const data = await apiGet<WatchlistsResponse>('/api/watchlists');
      syncWatchlists(data.watchlists || []);
      return data.watchlists || [];
    } catch (err) {
      setError(errorMessage(err));
      setLoading(false);
      return null;
    }
  }, [syncWatchlists]);

  useEffect(() => {
    void refreshWatchlists();
    const onVisible = () => {
      if (!document.hidden) void refreshWatchlists();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshWatchlists]);

  const selectWatchlist = useCallback(
    (id: string) => {
      if (!watchlistsRef.current.some((list) => list.id === id)) return;
      selectedRef.current = id;
      writeStoredSelection(userId, id);
      setSelectedId(id);
    },
    [userId]
  );

  const createWatchlist = useCallback(
    async (name: string): Promise<WatchlistItem> => {
      const response = await apiSend<{ watchlist: WatchlistItem; watchlists: WatchlistItem[] }>(
        '/api/watchlists',
        'POST',
        { name }
      );
      syncWatchlists(response.watchlists, response.watchlist.id);
      return response.watchlist;
    },
    [syncWatchlists]
  );

  const renameWatchlist = useCallback(
    async (id: string, name: string): Promise<WatchlistItem> => {
      const response = await apiSend<{ watchlist: WatchlistItem; watchlists: WatchlistItem[] }>(
        `/api/watchlists/${encodeURIComponent(id)}`,
        'PATCH',
        { name }
      );
      syncWatchlists(response.watchlists, selectedRef.current);
      return response.watchlist;
    },
    [syncWatchlists]
  );

  const deleteWatchlist = useCallback(
    async (id: string): Promise<void> => {
      const response = await apiSend<{ deleted: boolean; watchlists: WatchlistItem[] }>(
        `/api/watchlists/${encodeURIComponent(id)}`,
        'DELETE'
      );
      const next = response.watchlists || [];
      const preferred = selectedRef.current === id ? next[0]?.id ?? null : selectedRef.current;
      syncWatchlists(next, preferred);
    },
    [syncWatchlists]
  );

  const reorderWatchlists = useCallback(
    async (ids: string[]): Promise<WatchlistItem[]> => {
      const response = await apiSend<{ watchlists: WatchlistItem[] }>('/api/watchlists/order', 'PUT', { ids });
      const next = response.watchlists || [];
      syncWatchlists(next, selectedRef.current);
      return next;
    },
    [syncWatchlists]
  );

  const selected = useMemo(
    () => watchlists.find((list) => list.id === selectedId) || null,
    [watchlists, selectedId]
  );

  const value = useMemo<WatchlistContextValue>(
    () => ({
      watchlists,
      selectedId,
      selected,
      loading,
      error,
      selectWatchlist,
      refreshWatchlists,
      syncWatchlists,
      createWatchlist,
      renameWatchlist,
      deleteWatchlist,
      reorderWatchlists,
    }),
    [
      watchlists,
      selectedId,
      selected,
      loading,
      error,
      selectWatchlist,
      refreshWatchlists,
      syncWatchlists,
      createWatchlist,
      renameWatchlist,
      deleteWatchlist,
      reorderWatchlists,
    ]
  );

  return <WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>;
}

export function useWatchlists(): WatchlistContextValue {
  const context = useContext(WatchlistContext);
  if (!context) throw new Error('useWatchlists must be used inside WatchlistProvider');
  return context;
}
