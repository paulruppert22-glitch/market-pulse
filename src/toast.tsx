import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';

type ToastTone = 'info' | 'success' | 'error';

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

const TOAST_EVENT = 'market-pulse-toast';
let toastCounter = 0;

export function toast(message: string, tone: ToastTone = 'info') {
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { message, tone } }));
}

export function ToastHost() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const onToast = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string; tone?: ToastTone }>).detail;
      if (!detail?.message) return;
      const id = ++toastCounter;
      const item: ToastItem = { id, message: detail.message, tone: detail.tone || 'info' };
      setItems((previous) => [...previous.slice(-2), item]);
      const timer = window.setTimeout(() => {
        setItems((previous) => previous.filter((entry) => entry.id !== id));
      }, 3400);
      timers.current.push(timer);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      timers.current.forEach((timer) => window.clearTimeout(timer));
      timers.current = [];
    };
  }, []);

  return (
    <div className="toast-host" aria-live="polite" aria-atomic="false">
      {items.map((item) => {
        const Icon = item.tone === 'success' ? CheckCircle2 : item.tone === 'error' ? AlertCircle : Info;
        return (
          <div key={item.id} className={`toast toast-${item.tone}`} role="status">
            <Icon size={17} />
            <span>{item.message}</span>
          </div>
        );
      })}
    </div>
  );
}
