import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiGet, apiSend } from './api';
import type { AccountSettings } from './types';

export interface AuthUser {
  id: string;
  email: string;
  createdAt: number;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  streamerMode: boolean;
  setStreamerMode: (on: boolean) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const STREAMER_STORAGE_KEY = 'mp_streamer_mode_v1';

// A device copy keeps the screen hidden while the account settings load or on a signed-out / demo view.
function readDeviceStreamerMode(): boolean {
  try {
    return window.localStorage.getItem(STREAMER_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberDeviceStreamerMode(on: boolean) {
  try {
    window.localStorage.setItem(STREAMER_STORAGE_KEY, on ? '1' : '0');
  } catch {
    // Local storage can be blocked in private mode. The account setting still applies while signed in.
  }
}

async function loadAccountStreamerMode(): Promise<boolean | null> {
  try {
    const settings = await apiGet<AccountSettings>('/api/settings');
    return settings.streamerMode === true;
  } catch {
    return null;
  }
}

// A shared browser must not keep getting the old account's notifications after sign out.
async function detachBrowserPush() {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const registration = await navigator.serviceWorker.getRegistration();
    const pushManager = registration?.pushManager;
    const subscription = pushManager ? await pushManager.getSubscription() : null;
    if (!subscription) return;
    await apiSend<{ removed: boolean; deviceCount: number }>('/api/push/subscribe', 'DELETE', {
      endpoint: subscription.endpoint,
    }).catch(() => null);
    await subscription.unsubscribe().catch(() => false);
  } catch (err) {
    console.warn('[push] Could not detach this device before sign out:', err);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [streamerMode, setStreamerModeState] = useState(readDeviceStreamerMode);

  const applyStreamerMode = useCallback((on: boolean) => {
    setStreamerModeState(on);
    rememberDeviceStreamerMode(on);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let nextUser: AuthUser | null = null;
      try {
        const data = await apiGet<{ user: AuthUser | null }>('/api/auth/session');
        nextUser = data.user || null;
      } catch {
        nextUser = null;
      }
      if (cancelled) return;
      setUser(nextUser);
      if (nextUser) {
        const serverMode = await loadAccountStreamerMode();
        if (cancelled) return;
        if (serverMode !== null) applyStreamerMode(serverMode);
      }
      if (!cancelled) setLoading(false);
    })();

    const onExpired = () => setUser(null);
    window.addEventListener('market-pulse-auth-expired', onExpired);
    return () => {
      cancelled = true;
      window.removeEventListener('market-pulse-auth-expired', onExpired);
    };
  }, [applyStreamerMode]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const response = await apiSend<{ user: AuthUser }>('/api/auth/login', 'POST', { email, password });
      setUser(response.user);
      const serverMode = await loadAccountStreamerMode();
      if (serverMode !== null) applyStreamerMode(serverMode);
    },
    [applyStreamerMode]
  );

  const signUp = useCallback(
    async (email: string, password: string) => {
      const response = await apiSend<{ user: AuthUser }>('/api/auth/register', 'POST', { email, password });
      setUser(response.user);
      const serverMode = await loadAccountStreamerMode();
      if (serverMode !== null) applyStreamerMode(serverMode);
    },
    [applyStreamerMode]
  );

  const signOut = useCallback(async () => {
    await detachBrowserPush();
    await apiSend<{ ok: boolean }>('/api/auth/logout', 'POST', {});
    setUser(null);
  }, []);

  const setStreamerMode = useCallback(
    async (on: boolean) => {
      if (!user) {
        applyStreamerMode(on);
        return;
      }
      const response = await apiSend<AccountSettings>('/api/settings', 'PUT', { streamerMode: on });
      applyStreamerMode(response.streamerMode === true);
    },
    [user, applyStreamerMode]
  );

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, streamerMode, setStreamerMode, signIn, signUp, signOut }),
    [user, loading, streamerMode, setStreamerMode, signIn, signUp, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
