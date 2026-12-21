import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { signalClass } from '../format';
import type { Signal } from '../types';

interface SignalBadgeProps {
  signal: Signal | string;
  size?: 'sm' | 'md' | 'lg';
  showIcon?: boolean;
}

export function SignalBadge({ signal, size = 'md', showIcon = true }: SignalBadgeProps) {
  const cls = signalClass(signal);
  const Icon = String(signal).includes('Buy') ? ArrowUpRight : String(signal).includes('Sell') ? ArrowDownRight : Minus;
  const iconSize = size === 'sm' ? 12 : size === 'lg' ? 16 : 14;
  return (
    <span className={`signal-badge signal-${cls} size-${size}`}>
      {showIcon && <Icon size={iconSize} strokeWidth={2.5} aria-hidden="true" />}
      <span>{signal}</span>
    </span>
  );
}
