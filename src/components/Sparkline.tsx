import { useId } from 'react';

interface SparklineProps {
  data: number[];
  trend: 'up' | 'down' | 'flat';
  width?: number;
  height?: number;
}

export function Sparkline({ data, trend, width = 72, height = 32 }: SparklineProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const W = 100;
  const H = 36;
  const pad = 3;
  const values = (data || []).filter((value) => Number.isFinite(value));
  const color =
    trend === 'up' ? 'var(--up)' : trend === 'down' ? 'var(--down)' : 'var(--faint)';

  if (values.length < 2) {
    return (
      <svg className="sparkline" width={width} height={height} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" y1={H / 2} x2={W} y2={H / 2} stroke="var(--faint)" strokeWidth="1.6" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * W;
    const y = span === 0 ? H / 2 : H - pad - ((value - min) / span) * (H - pad * 2);
    return [x, y] as const;
  });
  const linePath = points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
  const areaPath = `${linePath} L ${W} ${H} L 0 ${H} Z`;

  return (
    <svg className="sparkline" width={width} height={height} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`spark-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.26" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#spark-${uid})`} />
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
