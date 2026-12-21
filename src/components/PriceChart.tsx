import { useId, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { fmtChartTick, fmtChartTooltip, fmtPrice } from '../format';
import type { ChartPoint } from '../types';

interface PriceChartProps {
  points: ChartPoint[];
  range: string;
  previousClose?: number;
  positive: boolean;
  currency?: string;
  hoverIndex: number | null;
  onHoverIndexChange: (index: number | null) => void;
}

export function PriceChart({
  points,
  range,
  previousClose,
  positive,
  currency = 'USD',
  hoverIndex,
  onHoverIndexChange,
}: PriceChartProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const activePointerRef = useRef<number | null>(null);

  const model = useMemo(() => {
    const n = points.length;
    if (!n) return null;
    const W = 640;
    const H = 240;
    const padTop = 14;
    const padBottom = 14;
    const values = points.map((point) => point.c).filter((value) => Number.isFinite(value));
    if (!values.length) return null;

    let min = Math.min(...values);
    let max = Math.max(...values);
    const includePrevious =
      range === '1d' && typeof previousClose === 'number' && Number.isFinite(previousClose) && previousClose > 0;
    if (includePrevious) {
      min = Math.min(min, previousClose as number);
      max = Math.max(max, previousClose as number);
    }
    let span = max - min;
    if (span <= 0) {
      span = max > 0 ? max * 0.01 : 1;
      min -= span / 2;
      max += span / 2;
    } else {
      min -= span * 0.06;
      max += span * 0.06;
    }
    const usable = H - padTop - padBottom;
    const xFor = (index: number) => (n === 1 ? W / 2 : (index / (n - 1)) * W);
    const yFor = (value: number) => padTop + (1 - (value - min) / (max - min)) * usable;

    const coords = points.map((point, index) => [xFor(index), yFor(point.c)] as const);
    const linePath = coords.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
    const areaPath = `${linePath} L ${coords[coords.length - 1][0].toFixed(2)} ${H} L ${coords[0][0].toFixed(2)} ${H} Z`;
    const previousY = includePrevious ? yFor(previousClose as number) : null;

    return { W, H, coords, linePath, areaPath, previousY, yFor, xFor };
  }, [points, range, previousClose]);

  if (!model) {
    return <div className="chart-empty">Chart data is not available for this range.</div>;
  }

  const { W, H, coords, linePath, areaPath, previousY } = model;
  const n = points.length;
  const color = positive ? 'var(--up)' : 'var(--down)';

  const clearHover = () => onHoverIndexChange(null);

  const pickIndex = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    onHoverIndexChange(Math.round(fraction * (n - 1)));
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType !== 'mouse') {
      event.preventDefault();
      activePointerRef.current = event.pointerId;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture can fail if the pointer is already gone. Drag still works inside the chart.
      }
    }
    pickIndex(event);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'mouse') {
      pickIndex(event);
      return;
    }
    if (activePointerRef.current !== event.pointerId) return;
    pickIndex(event);
  };

  const endTouchDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'mouse' || activePointerRef.current !== event.pointerId) return;
    activePointerRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // The browser may have released the pointer already.
    }
    clearHover();
  };

  const handlePointerLeave = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'mouse') clearHover();
  };

  const handlePointerCancel = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType !== 'mouse' && activePointerRef.current !== event.pointerId) return;
    if (activePointerRef.current === event.pointerId) activePointerRef.current = null;
    clearHover();
  };

  const handleLostPointerCapture = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (activePointerRef.current !== event.pointerId) return;
    activePointerRef.current = null;
    clearHover();
  };

  const safeHoverIndex = hoverIndex != null ? Math.max(0, Math.min(n - 1, hoverIndex)) : null;
  const hoverPoint = safeHoverIndex != null ? points[safeHoverIndex] : null;
  const hoverCoord = safeHoverIndex != null ? coords[safeHoverIndex] : null;
  const hoverXPct = hoverCoord ? (hoverCoord[0] / W) * 100 : 0;
  const hoverYPct = hoverCoord ? (hoverCoord[1] / H) * 100 : 0;

  return (
    <div className="chart-wrap">
      <div className="chart-canvas">
        <svg
          className="price-chart-svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Price chart for ${range} range`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endTouchDrag}
          onPointerCancel={handlePointerCancel}
          onPointerLeave={handlePointerLeave}
          onLostPointerCapture={handleLostPointerCapture}
        >
          <defs>
            <linearGradient id={`chart-fill-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.24" />
              <stop offset="100%" stopColor={color} stopOpacity="0.01" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((fraction) => (
            <line
              key={fraction}
              x1="0"
              x2={W}
              y1={H * fraction}
              y2={H * fraction}
              stroke="rgba(148, 163, 184, 0.11)"
              strokeWidth="1"
              strokeDasharray="3 6"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {previousY != null && (
            <line
              x1="0"
              x2={W}
              y1={previousY}
              y2={previousY}
              stroke="rgba(226, 235, 248, 0.28)"
              strokeWidth="1"
              strokeDasharray="5 5"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <path d={areaPath} fill={`url(#chart-fill-${uid})`} />
          <path
            d={linePath}
            fill="none"
            stroke={color}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>

        {hoverPoint && hoverCoord && (
          <>
            <div className="chart-crosshair" style={{ left: `${hoverXPct}%` }} aria-hidden="true" />
            <div
              className="chart-hover-dot"
              style={{ left: `${hoverXPct}%`, top: `${hoverYPct}%`, background: color }}
              aria-hidden="true"
            />
            <div
              className={`chart-tooltip ${hoverXPct > 56 ? 'align-right' : 'align-left'}`}
              style={hoverXPct > 56 ? { right: `${Math.max(1.5, 100 - hoverXPct)}%` } : { left: `${Math.max(1.5, hoverXPct)}%` }}
              aria-hidden="true"
            >
              <strong>{fmtPrice(hoverPoint.c, currency)}</strong>
              <span>{fmtChartTooltip(hoverPoint.t, range)}</span>
            </div>
          </>
        )}
      </div>

      <div className="chart-axis" aria-hidden="true">
        <span>{fmtChartTick(points[0].t, range)}</span>
        <span>{fmtChartTick(points[Math.floor((points.length - 1) / 2)].t, range)}</span>
        <span>{fmtChartTick(points[points.length - 1].t, range)}</span>
      </div>
    </div>
  );
}
