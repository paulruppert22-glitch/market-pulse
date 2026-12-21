import { useId } from 'react';
import { signalClass } from '../format';
import type { Signal } from '../types';

interface ScoreRingProps {
  score: number;
  signal: Signal | string;
  size?: number;
  stroke?: number;
}

export function ScoreRing({ score, signal, size = 96, stroke = 8 }: ScoreRingProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, Number.isFinite(score) ? score : 0));
  const offset = circumference * (1 - clamped / 100);
  const cls = signalClass(signal);

  return (
    <div className={`score-ring signal-${cls}`} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <defs>
          <linearGradient id={`ring-${uid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.65" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="1" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="rgba(148, 163, 184, 0.14)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={`url(#ring-${uid})`}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className="score-ring-progress"
        />
      </svg>
      <div className="score-ring-center">
        <strong>{Math.round(clamped)}</strong>
        <span>/100</span>
      </div>
    </div>
  );
}
