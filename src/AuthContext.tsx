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

export interface AuthUser {
  id: string;
  email: string;
  createdAt: number;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    apiGet<{ user: AuthUser | null }>('/api/auth/session')
      .then((data) => {
        if (!cancelled) setUser(data.user || null);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const onExpired = () => setUser(null);
    window.addEventListener('market-pulse-auth-expired', onExpired);
    return () => {
      cancelled = true;
      window.removeEventListener('market-pulse-auth-expired', onExpired);
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const response = await apiSend<{ user: AuthUser }>('/api/auth/login', 'POST', { email, password });
    setUser(response.user);
  }, []);

  const signUp = useCallback(async (email: string, password: string) => {
    const response = await apiSend<{ user: AuthUser }>('/api/auth/register', 'POST', { email, password });
    setUser(response.user);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await apiSend<{ ok: boolean }>('/api/auth/logout', 'POST', {});
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, signIn, signUp, signOut }),
    [user, loading, signIn, signUp, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
