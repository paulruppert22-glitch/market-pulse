import type { AlertRule, AlertType, Signal } from './types';

export function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function fmtPrice(value: number | null | undefined, currency = 'USD'): string {
  if (!isNumber(value)) return 'N/A';
  const abs = Math.abs(value);
  if (abs >= 1) {
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: currency || 'USD',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value);
    } catch {
      return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
  }
  if (abs === 0) return '$0.00';
  return `$${Number(value.toPrecision(4))}`;
}

export function fmtChangeAmount(value: number | null | undefined, currency = 'USD'): string {
  if (!isNumber(value)) return 'N/A';
  const absText = fmtPrice(Math.abs(value), currency);
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${absText}`;
}

export function fmtPercent(value: number | null | undefined, digits = 2): string {
  if (!isNumber(value)) return 'N/A';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(digits)}%`;
}

export function fmtPlainPercent(value: number | null | undefined, digits = 1): string {
  if (!isNumber(value)) return 'N/A';
  return `${Math.abs(value).toFixed(digits)}%`;
}

export function fmtNumber(value: number | null | undefined, digits = 2): string {
  if (!isNumber(value)) return 'N/A';
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtCompact(value: number | null | undefined, prefix = ''): string {
  if (!isNumber(value)) return 'N/A';
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (abs >= 1e12) return `${sign}${prefix}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${prefix}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${prefix}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${prefix}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${prefix}${abs.toFixed(abs < 10 && abs % 1 !== 0 ? 2 : 0)}`;
}

export function fmtQuotePrice(value: number | null | undefined, currency = 'USD'): string {
  return fmtPrice(value, currency);
}

export function toneClass(value: number | null | undefined): 'up' | 'down' | 'flat' {
  if (!isNumber(value) || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

export function fmtTimeAgo(timestamp: number, now = Date.now()): string {
  const diff = Math.max(0, now - timestamp);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function fmtClock(timestamp: number | null | undefined): string {
  if (!isNumber(timestamp)) return '--:--:--';
  return new Date(timestamp).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function fmtShortTime(timestamp: number | null | undefined): string {
  if (!isNumber(timestamp)) return 'N/A';
  return new Date(timestamp).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function fmtFullDate(timestamp: number | null | undefined): string {
  if (!isNumber(timestamp)) return 'N/A';
  return new Date(timestamp).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function fmtChartTick(unixSeconds: number, range: string): string {
  const date = new Date(unixSeconds * 1000);
  if (range === '1d') {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  if (range === '5d') {
    return date.toLocaleDateString('en-US', { weekday: 'short' });
  }
  if (range === '1y') {
    return date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function fmtChartTooltip(unixSeconds: number, range: string): string {
  const date = new Date(unixSeconds * 1000);
  if (range === '1d') {
    return date.toLocaleString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      month: 'short',
      day: 'numeric',
    });
  }
  if (range === '5d') {
    return date.toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function signalClass(signal: Signal | string): string {
  switch (signal) {
    case 'Strong Buy':
      return 'strong-buy';
    case 'Buy':
      return 'buy';
    case 'Strong Sell':
      return 'strong-sell';
    case 'Sell':
      return 'sell';
    default:
      return 'hold';
  }
}

export function isSignal(value: unknown): value is Signal {
  return value === 'Strong Buy' || value === 'Buy' || value === 'Hold' || value === 'Sell' || value === 'Strong Sell';
}

export function toneForChange(value: number | null | undefined): 'up' | 'down' | 'flat' {
  return toneClass(value);
}

export function isPositiveMove(value: number | null | undefined): boolean {
  return isNumber(value) && value > 0;
}

export interface AlertTypeOption {
  value: AlertType;
  label: string;
  shortLabel: string;
  needsValue: boolean;
  valuePrefix: string;
  valueSuffix: string;
  valueLabel: string;
  helper: string;
}

export const ALERT_TYPE_OPTIONS: AlertTypeOption[] = [
  {
    value: 'price_above',
    label: 'Price rises above',
    shortLabel: 'Price above',
    needsValue: true,
    valuePrefix: '$',
    valueSuffix: '',
    valueLabel: 'Target price',
    helper: 'Triggers when the live price reaches or goes above your target.',
  },
  {
    value: 'price_below',
    label: 'Price falls below',
    shortLabel: 'Price below',
    needsValue: true,
    valuePrefix: '$',
    valueSuffix: '',
    valueLabel: 'Target price',
    helper: 'Triggers when the live price reaches or goes below your target.',
  },
  {
    value: 'percent_up',
    label: 'Daily move up by',
    shortLabel: 'Daily gain',
    needsValue: true,
    valuePrefix: '',
    valueSuffix: '%',
    valueLabel: 'Daily gain (%)',
    helper: 'Triggers when the price is up by at least this percent today.',
  },
  {
    value: 'percent_down',
    label: 'Daily move down by',
    shortLabel: 'Daily drop',
    needsValue: true,
    valuePrefix: '',
    valueSuffix: '%',
    valueLabel: 'Daily drop (%)',
    helper: 'Triggers when the price is down by at least this percent today.',
  },
  {
    value: 'signal_change',
    label: 'Analysis signal changes',
    shortLabel: 'Signal change',
    needsValue: false,
    valuePrefix: '',
    valueSuffix: '',
    valueLabel: '',
    helper: 'Triggers when the AI analysis moves to a different signal, such as Buy to Hold.',
  },
];

export function alertTypeOption(type: AlertType): AlertTypeOption {
  return ALERT_TYPE_OPTIONS.find((item) => item.value === type) || ALERT_TYPE_OPTIONS[0];
}

export function describeAlertRule(alert: AlertRule): string {
  const option = alertTypeOption(alert.type);
  if (alert.type === 'signal_change') {
    const base = 'Analysis signal changes';
    return alert.lastSignal ? `${base} (current: ${alert.lastSignal})` : base;
  }
  if (alert.type === 'percent_up' || alert.type === 'percent_down') {
    return `${option.shortLabel} of ${alert.value}% or more`;
  }
  return `${option.shortLabel} ${fmtPrice(alert.value, 'USD')}`;
}

// ---------- Portfolio helpers ----------

export function fmtQuantity(value: number | null | undefined): string {
  if (!isNumber(value)) return 'N/A';
  return value.toLocaleString('en-US', { maximumFractionDigits: value >= 1 ? 5 : 8 });
}

// Parses typed numbers with US or German separators, e.g. 1,234.56 or 1.234,56. Matches the server rules.
export function parseDecimalInput(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  text = text
    .replace(/[$€£¥]/g, '')
    .replace(/[\s\u00a0\u202f']/g, '')
    .replace(/[.,]+$/, '');
  if (!/^\d[\d.,]*$/.test(text)) return null;
  const hasDot = text.includes('.');
  const hasComma = text.includes(',');
  if (hasDot && hasComma) {
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) text = text.replace(/\./g, '').replace(',', '.');
    else text = text.replace(/,/g, '');
  } else if (hasComma) {
    const parts = text.split(',');
    if (parts.length > 2) {
      if (!parts.slice(1).every((part) => part.length === 3)) return null;
      text = parts.join('');
    } else {
      const [intPart, frac] = parts;
      if (!frac) return null;
      if (frac.length === 3 && intPart.length >= 1 && intPart.length <= 3 && !/^0+$/.test(intPart)) text = `${intPart}${frac}`;
      else text = `${intPart}.${frac}`;
    }
  } else if (hasDot) {
    const parts = text.split('.');
    if (parts.length > 2) {
      if (!parts.slice(1).every((part) => part.length === 3)) return null;
      text = parts.join('');
    } else {
      const [intPart, frac] = parts;
      if (!frac) return null;
      if (frac.length === 3 && intPart.length >= 1 && intPart.length <= 3 && !/^0+$/.test(intPart)) text = `${intPart}${frac}`;
      else text = `${intPart}.${frac}`;
    }
  }
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function localTodayString(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function dateIsValidIso(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function fmtShortDate(value: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!match) return value || 'N/A';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function heldDuration(value: string, now = Date.now()): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!match) return '';
  const start = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const current = new Date(now);
  const todayUtc = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
  const days = Math.floor((todayUtc - start) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return '1 day ago';
  if (days < 60) return `${days} days ago`;
  if (days < 730) {
    const months = Math.round(days / 30.44);
    return `${months} months ago`;
  }
  const years = days / 365.25;
  return `${years.toFixed(years < 10 ? 1 : 0)} years ago`;
}
