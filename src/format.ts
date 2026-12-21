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
