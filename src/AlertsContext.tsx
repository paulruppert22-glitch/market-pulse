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
import type { AlertRule, AlertType, AlertsResponse, AppNotification, PushTestResult } from './types';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type PermissionState = NotificationPermission | 'unsupported';

export interface EnablePushResult {
  permission: PermissionState;
  pushSubscribed: boolean;
  error: string | null;
}

interface NewAlertInput {
  symbol: string;
  type: AlertType;
  value?: number | null;
}

interface AlertsContextValue {
  data: AlertsResponse | null;
  loading: boolean;
  error: string | null;
  alerts: AlertRule[];
  notifications: AppNotification[];
  unreadCount: number;
  refreshAlerts: () => Promise<AlertsResponse | null>;
  createAlert: (input: NewAlertInput) => Promise<AlertRule>;
  deleteAlert: (id: string) => Promise<void>;
  resetAlert: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  permission: PermissionState;
  enablePush: () => Promise<EnablePushResult>;
  disablePush: () => Promise<void>;
  sendTestPush: () => Promise<PushTestResult>;
  pushSupported: boolean;
  pushConfigured: boolean;
  pushSubscribed: boolean;
  pushBusy: boolean;
  pushError: string | null;
  pushOptedOut: boolean;
  isStandalone: boolean;
  isIOS: boolean;
  installAvailable: boolean;
  promptInstall: () => Promise<boolean>;
}

const AlertsContext = createContext<AlertsContextValue | null>(null);
const LAST_ID_KEY = 'mp_last_notification_id';
const PUSH_OPT_OUT_KEY = 'mp_push_opted_out';
const POLL_MS = 6000;

function readStoredLastId(): string | null {
  try {
    return window.localStorage.getItem(LAST_ID_KEY);
  } catch {
    return null;
  }
}

function writeStoredLastId(id: string | null) {
  try {
    if (id) window.localStorage.setItem(LAST_ID_KEY, id);
    else window.localStorage.removeItem(LAST_ID_KEY);
  } catch {
    // Local storage can be blocked in private mode. In-app alerts still work.
  }
}

function readPushOptOut(): boolean {
  try {
    return window.localStorage.getItem(PUSH_OPT_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

function writePushOptOut(value: boolean) {
  try {
    if (value) window.localStorage.setItem(PUSH_OPT_OUT_KEY, '1');
    else window.localStorage.removeItem(PUSH_OPT_OUT_KEY);
  } catch {
    // Without local storage, the choice lasts until this tab closes.
  }
}

function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const media = window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone = Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return media || iosStandalone;
}

function detectPushApiSupport(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (!('serviceWorker' in navigator) || typeof Notification === 'undefined') return false;
  if ('PushManager' in window) return true;
  try {
    return typeof ServiceWorkerRegistration !== 'undefined' && 'pushManager' in ServiceWorkerRegistration.prototype;
  } catch {
    return false;
  }
}

function pushEligibleNow(): boolean {
  return detectPushApiSupport() && (!isIosDevice() || detectStandalone());
}

function urlBase64ToUint8Array(value: string): Uint8Array {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function keyBytes(key: unknown): Uint8Array | null {
  if (key instanceof ArrayBuffer) return new Uint8Array(key);
  if (ArrayBuffer.isView(key)) return new Uint8Array(key.buffer, key.byteOffset, key.byteLength);
  return null;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function AlertsProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AlertsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [permission, setPermission] = useState<PermissionState>(() =>
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  );
  const [pushApiSupported] = useState<boolean>(() => detectPushApiSupport());
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushOptedOut, setPushOptedOut] = useState<boolean>(() => readPushOptOut());
  const [isStandalone, setIsStandalone] = useState<boolean>(() => detectStandalone());
  const [isIOS] = useState<boolean>(() => isIosDevice());
  const [installAvailable, setInstallAvailable] = useState(false);

  const installEventRef = useRef<BeforeInstallPromptEvent | null>(null);
  const initializedRef = useRef(false);
  const lastIdRef = useRef<string | null>(readStoredLastId());
  const refreshRef = useRef<() => Promise<AlertsResponse | null>>(async () => null);
  const dataRef = useRef<AlertsResponse | null>(null);
  const pushSubscribedRef = useRef(false);
  const lastAutoPushSyncRef = useRef<string | null>(null);

  // Web push on iPhone only works inside the Home Screen app (iOS 16.4+).
  const pushSupported = pushApiSupported && (!isIOS || isStandalone);
  const pushConfigured = Boolean(data?.push?.enabled && data.push.publicKey);

  const markPushSubscribed = useCallback((value: boolean) => {
    pushSubscribedRef.current = value;
    setPushSubscribed(value);
  }, []);

  const showBrowserNotification = useCallback(async (item: AppNotification) => {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const options: NotificationOptions = {
      body: item.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: `market-pulse-${item.id}`,
      data: { url: '/alerts' },
    };
    try {
      if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.getRegistration();
        if (registration) {
          await registration.showNotification(item.title, options);
          return;
        }
      }
      new Notification(item.title, options);
    } catch {
      try {
        new Notification(item.title, { body: item.body });
      } catch {
        // Some mobile browsers only allow notifications through a service worker.
      }
    }
  }, []);

  const applyAlertsData = useCallback(
    (next: AlertsResponse) => {
      const list = next.notifications || [];
      const newestId = list[0]?.id ?? null;
      if (!initializedRef.current) {
        // Baseline the first load so old alerts do not pop up again on every page open.
        initializedRef.current = true;
        lastIdRef.current = newestId;
        writeStoredLastId(newestId);
      } else if (newestId && newestId !== lastIdRef.current) {
        const previousId = lastIdRef.current;
        const previousIndex = previousId ? list.findIndex((item) => item.id === previousId) : -1;
        const fresh = previousId && previousIndex !== -1 ? list.slice(0, previousIndex) : list.filter((item) => !item.read);
        lastIdRef.current = newestId;
        writeStoredLastId(newestId);
        // When web push is active, the service worker shows each alert as it arrives.
        // A second notification from this page would duplicate it on the phone.
        if (
          fresh.length &&
          !pushSubscribedRef.current &&
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          for (const item of [...fresh].reverse()) {
            void showBrowserNotification(item);
          }
        }
      } else if (!newestId && lastIdRef.current) {
        lastIdRef.current = null;
        writeStoredLastId(null);
      }
      dataRef.current = next;
      setData(next);
    },
    [showBrowserNotification]
  );

  const refreshAlerts = useCallback(async (): Promise<AlertsResponse | null> => {
    try {
      const next = await apiGet<AlertsResponse>('/api/alerts');
      applyAlertsData(next);
      setError(null);
      return next;
    } catch (err) {
      setError(errorMessage(err));
      return null;
    } finally {
      setLoading(false);
    }
  }, [applyAlertsData]);

  refreshRef.current = refreshAlerts;

  const subscribeForPush = useCallback(
    async ({ force }: { force: boolean }): Promise<{ ok: boolean; error: string | null }> => {
      if (!force && readPushOptOut()) return { ok: false, error: null };
      if (force) {
        writePushOptOut(false);
        setPushOptedOut(false);
      }
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
        const message = 'Allow notifications first, then try again.';
        setPushError(message);
        return { ok: false, error: message };
      }
      if (!pushEligibleNow()) {
        const message =
          isIosDevice() && !detectStandalone()
            ? 'Add Market Pulse to your Home Screen and open it from that icon to use web push.'
            : 'This browser cannot use web push notifications.';
        setPushError(message);
        return { ok: false, error: message };
      }
      const config = dataRef.current?.push;
      if (!config?.enabled || !config.publicKey) {
        const message = 'Web push is not set up on the server.';
        setPushError(message);
        return { ok: false, error: message };
      }

      setPushBusy(true);
      setPushError(null);
      try {
        let registration = await navigator.serviceWorker.getRegistration();
        if (!registration) registration = await navigator.serviceWorker.register('/sw.js');
        registration = await withTimeout(
          navigator.serviceWorker.ready,
          12000,
          'The service worker did not start in time. Try again.'
        );

        let subscription = await registration.pushManager.getSubscription();
        const serverKey = urlBase64ToUint8Array(config.publicKey);
        const existingKey = keyBytes(subscription?.options?.applicationServerKey);
        if (subscription && existingKey && !sameBytes(existingKey, serverKey)) {
          // A different VAPID key means the stored subscription cannot be used by this server.
          await subscription.unsubscribe().catch(() => false);
          subscription = null;
        }
        if (!subscription) {
          subscription = await withTimeout(
            registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: serverKey as BufferSource,
            }),
            15000,
            'The push service did not answer in time. Try again.'
          );
        }

        const response = await apiSend<{ deviceCount: number }>('/api/push/subscribe', 'POST', {
          subscription: subscription.toJSON(),
        });
        markPushSubscribed(true);
        setPushError(null);
        lastAutoPushSyncRef.current = config.publicKey;
        const current = dataRef.current;
        if (current) {
          const next: AlertsResponse = {
            ...current,
            push: { ...current.push, deviceCount: response.deviceCount },
          };
          dataRef.current = next;
          setData(next);
        }
        return { ok: true, error: null };
      } catch (err) {
        console.warn('[push] Could not enable web push:', err);
        const raw = errorMessage(err);
        let message = raw;
        if (/push service|Registration failed/i.test(raw)) {
          message = 'This browser could not reach its push service. Check your connection and try again.';
        } else if (/permission|notallowed/i.test(raw)) {
          message = 'Notification permission is blocked. Allow notifications for Market Pulse, then try again.';
        }
        setPushError(message);
        markPushSubscribed(false);
        return { ok: false, error: message };
      } finally {
        setPushBusy(false);
      }
    },
    [markPushSubscribed]
  );

  const enablePush = useCallback(async (): Promise<EnablePushResult> => {
    if (typeof Notification === 'undefined') {
      const message = 'This browser does not support notifications.';
      setPermission('unsupported');
      setPushError(message);
      return { permission: 'unsupported', pushSubscribed: false, error: message };
    }
    let current: PermissionState = Notification.permission;
    if (current !== 'granted') {
      try {
        // Call requestPermission directly from the tap handler so Safari accepts the gesture.
        current = await Notification.requestPermission();
      } catch {
        current = Notification.permission;
      }
      setPermission(current);
    }
    if (current !== 'granted') {
      return { permission: current, pushSubscribed: false, error: null };
    }
    // Mark this key as handled so the auto-sync effect does not repeat a failed manual attempt.
    lastAutoPushSyncRef.current = dataRef.current?.push?.publicKey ?? null;
    const result = await subscribeForPush({ force: true });
    return { permission: current, pushSubscribed: result.ok, error: result.error };
  }, [subscribeForPush]);

  const disablePush = useCallback(async (): Promise<void> => {
    setPushBusy(true);
    setPushError(null);
    try {
      if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (subscription) {
          const endpoint = subscription.endpoint;
          const unsubscribed = await subscription.unsubscribe().catch(() => false);
          if (!unsubscribed) console.warn('[push] The browser did not confirm local push unsubscribe.');
          await apiSend<{ removed: boolean; deviceCount: number }>('/api/push/subscribe', 'DELETE', { endpoint }).catch(
            (err) => {
              console.warn('[push] Could not remove the server subscription:', err);
            }
          );
        }
      }
      writePushOptOut(true);
      setPushOptedOut(true);
      markPushSubscribed(false);
      setPushError(null);
      await refreshRef.current();
    } finally {
      setPushBusy(false);
    }
  }, [markPushSubscribed]);

  const sendTestPush = useCallback(async (): Promise<PushTestResult> => {
    try {
      return await apiSend<PushTestResult>('/api/push/test', 'POST', {});
    } finally {
      await refreshRef.current();
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (cancelled) return;
      await refreshRef.current();
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshRef.current();
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void refreshRef.current();
    };
    const onFocus = () => {
      if (typeof Notification !== 'undefined') setPermission(Notification.permission);
      else setPermission('unsupported');
      void refreshRef.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    const syncPermission = () => {
      if (typeof Notification !== 'undefined') setPermission(Notification.permission);
      else setPermission('unsupported');
    };
    const media = window.matchMedia('(display-mode: standalone)');
    const onDisplayMode = () => setIsStandalone(detectStandalone());
    const onInstallPrompt = (event: Event) => {
      event.preventDefault();
      installEventRef.current = event as BeforeInstallPromptEvent;
      setInstallAvailable(true);
    };
    const onInstalled = () => {
      installEventRef.current = null;
      setInstallAvailable(false);
      setIsStandalone(detectStandalone());
    };
    media.addEventListener?.('change', onDisplayMode);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('beforeinstallprompt', onInstallPrompt);
    document.addEventListener('visibilitychange', syncPermission);
    return () => {
      media.removeEventListener?.('change', onDisplayMode);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('beforeinstallprompt', onInstallPrompt);
      document.removeEventListener('visibilitychange', syncPermission);
    };
  }, []);

  useEffect(() => {
    if (permission !== 'granted') lastAutoPushSyncRef.current = null;
  }, [permission]);

  // When permission is already granted (for example on a later visit), make sure this
  // browser still has a push subscription and that the server knows about it.
  useEffect(() => {
    if (pushOptedOut || permission !== 'granted' || !pushSupported) return;
    if (!data?.push?.enabled || !data.push.publicKey) return;
    const key = data.push.publicKey;
    if (lastAutoPushSyncRef.current === key) return;
    lastAutoPushSyncRef.current = key;
    void subscribeForPush({ force: false });
  }, [pushOptedOut, permission, pushSupported, data?.push?.enabled, data?.push?.publicKey, subscribeForPush]);

  const createAlert = useCallback(
    async (input: NewAlertInput): Promise<AlertRule> => {
      const response = await apiSend<{ alert: AlertRule }>('/api/alerts', 'POST', input);
      await refreshRef.current();
      window.setTimeout(() => {
        void refreshRef.current();
      }, 900);
      return response.alert;
    },
    []
  );

  const deleteAlert = useCallback(async (id: string) => {
    await apiSend<{ deleted: boolean }>(`/api/alerts/${encodeURIComponent(id)}`, 'DELETE');
    await refreshRef.current();
  }, []);

  const resetAlert = useCallback(async (id: string) => {
    await apiSend<{ alert: AlertRule }>(`/api/alerts/${encodeURIComponent(id)}/reset`, 'POST');
    await refreshRef.current();
    window.setTimeout(() => {
      void refreshRef.current();
    }, 900);
  }, []);

  const markAllRead = useCallback(async () => {
    setData((previous) =>
      previous
        ? {
            ...previous,
            unreadCount: 0,
            notifications: previous.notifications.map((item) => ({ ...item, read: true })),
          }
        : previous
    );
    try {
      await apiSend<{ unreadCount: number }>('/api/notifications/read', 'POST', {});
    } catch (err) {
      setError(errorMessage(err));
    }
    await refreshRef.current();
  }, []);

  const markRead = useCallback(async (id: string) => {
    setData((previous) => {
      if (!previous) return previous;
      const notifications = previous.notifications.map((item) => (item.id === id ? { ...item, read: true } : item));
      return { ...previous, notifications, unreadCount: notifications.filter((item) => !item.read).length };
    });
    try {
      await apiSend<{ unreadCount: number }>('/api/notifications/read', 'POST', { id });
    } catch (err) {
      setError(errorMessage(err));
    }
    await refreshRef.current();
  }, []);

  const promptInstall = useCallback(async (): Promise<boolean> => {
    const event = installEventRef.current;
    if (!event) return false;
    try {
      await event.prompt();
      const choice = await event.userChoice;
      installEventRef.current = null;
      setInstallAvailable(false);
      return choice.outcome === 'accepted';
    } catch {
      return false;
    }
  }, []);

  const value = useMemo<AlertsContextValue>(
    () => ({
      data,
      loading,
      error,
      alerts: data?.alerts || [],
      notifications: data?.notifications || [],
      unreadCount: data?.unreadCount || 0,
      refreshAlerts,
      createAlert,
      deleteAlert,
      resetAlert,
      markAllRead,
      markRead,
      permission,
      enablePush,
      disablePush,
      sendTestPush,
      pushSupported,
      pushConfigured,
      pushSubscribed,
      pushBusy,
      pushError,
      pushOptedOut,
      isStandalone,
      isIOS,
      installAvailable,
      promptInstall,
    }),
    [
      data,
      loading,
      error,
      refreshAlerts,
      createAlert,
      deleteAlert,
      resetAlert,
      markAllRead,
      markRead,
      permission,
      enablePush,
      disablePush,
      sendTestPush,
      pushSupported,
      pushConfigured,
      pushSubscribed,
      pushBusy,
      pushError,
      pushOptedOut,
      isStandalone,
      isIOS,
      installAvailable,
      promptInstall,
    ]
  );

  return <AlertsContext.Provider value={value}>{children}</AlertsContext.Provider>;
}

export function useAlerts(): AlertsContextValue {
  const context = useContext(AlertsContext);
  if (!context) throw new Error('useAlerts must be used inside AlertsProvider');
  return context;
}
