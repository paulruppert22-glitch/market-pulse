import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Hand, Minus, Slash, Square, Trash2, Type, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { fmtCompact, fmtPrice } from '../format';
import type { Candle, CandleTimeframe, CandlesResponse } from '../types';

type ChartTool = 'pan' | 'trend' | 'hline' | 'rect' | 'text';
type Anchor = { t: number; p: number };
type Drawing =
  | { id: string; type: 'trend'; t1: number; p1: number; t2: number; p2: number }
  | { id: string; type: 'hline'; p: number }
  | { id: string; type: 'rect'; t1: number; p1: number; t2: number; p2: number }
  | { id: string; type: 'text'; t: number; p: number; text: string };

const STORAGE_KEY = 'mp_chart_drawings_v1';
const MAX_DRAWINGS = 200;
const MAX_NOTE_LENGTH = 80;
const MIN_VISIBLE = 8;

const BASE_CHART_HEIGHT = 340;
const MIN_CHART_HEIGHT = 240;
const MIN_CHART_WIDTH = 260;
const TOP_PAD = 8;
const GAP = 8;
const AXIS_W = 56;
const AXIS_BOTTOM = 24;

const DRAW_COLOR = '#f5b84a';
const DRAW_PENDING = '#5bd8ff';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function defaultVisibleCount(total: number, timeframe: CandleTimeframe): number {
  const wanted = timeframe === '1m' ? 22 : timeframe === '1d' ? 78 : timeframe === '10s' ? 72 : 70;
  return Math.max(1, Math.min(total, wanted));
}

function makeId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2, 10);
  return `d-${random}`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStoredDrawing(value: unknown): value is Drawing {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== 'string' || !item.id) return false;
  if (item.type === 'hline') return isFiniteNumber(item.p);
  if (item.type === 'trend' || item.type === 'rect') {
    return isFiniteNumber(item.t1) && isFiniteNumber(item.p1) && isFiniteNumber(item.t2) && isFiniteNumber(item.p2);
  }
  if (item.type === 'text') {
    return isFiniteNumber(item.t) && isFiniteNumber(item.p) && typeof item.text === 'string' && item.text.trim().length > 0;
  }
  return false;
}

function loadDrawings(symbol: string): Drawing[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const all = JSON.parse(raw) as Record<string, unknown>;
    const list = all && typeof all === 'object' ? all[symbol] : null;
    if (!Array.isArray(list)) return [];
    return list.filter(isStoredDrawing).slice(-MAX_DRAWINGS);
  } catch {
    return [];
  }
}

function persistDrawings(symbol: string, list: Drawing[]) {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    let all: Record<string, Drawing[]> = {};
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) all = parsed as Record<string, Drawing[]>;
    }
    if (list.length) all[symbol] = list;
    else delete all[symbol];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Local storage can be blocked or full. Drawings still stay for this visit.
  }
}

function fmtAxisPrice(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 10000) return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (abs >= 1000) return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (abs >= 1) return value.toFixed(2);
  return Number(value.toPrecision(4)).toString();
}

function fmtAxisTime(t: number, timeframe: CandleTimeframe): string {
  const date = new Date(t * 1000);
  if (timeframe === '10s') {
    // 24-hour time keeps 10-second axis labels short enough for a phone screen.
    return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  }
  if (timeframe === '1min') {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  if (timeframe === '1d') {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function fmtReadoutTime(t: number, timeframe: CandleTimeframe): string {
  const date = new Date(t * 1000);
  if (timeframe === '1m') {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  if (timeframe === '10s') {
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  }
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

interface CandleChartProps {
  data: CandlesResponse;
  timeframe: CandleTimeframe;
}

interface CandleSeriesProps {
  visible: Candle[];
  bounds: { min: number; max: number; maxVol: number };
  plotW: number;
  priceH: number;
  volH: number;
  volBottom: number;
  cw: number;
  bodyW: number;
  plotClipId: string;
  volClipId: string;
}

// The candle and volume marks use only the visible slice, view size and bounds as inputs.
// Memoising this layer keeps pointer moves, crosshair updates and drawing edits cheap on a phone.
const CandleSeries = memo(function CandleSeries({
  visible,
  bounds,
  plotW,
  priceH,
  volH,
  volBottom,
  cw,
  bodyW,
  plotClipId,
  volClipId,
}: CandleSeriesProps) {
  const yForPrice = (price: number) => TOP_PAD + (1 - (price - bounds.min) / (bounds.max - bounds.min)) * priceH;
  const xForOffset = (offset: number) => (offset + 0.5) * cw;
  return (
    <>
      <g clipPath={`url(#${volClipId})`}>
        {visible.map((candle, offset) => {
          const height = Math.max(0.6, (candle.v / bounds.maxVol) * (volH - 4));
          const x = xForOffset(offset);
          const up = candle.c >= candle.o;
          return (
            <rect
              key={`v-${candle.t}`}
              x={x - bodyW / 2}
              y={volBottom - height}
              width={bodyW}
              height={height}
              fill={up ? 'var(--up)' : 'var(--down)'}
              opacity={0.42}
            />
          );
        })}
      </g>
      <g clipPath={`url(#${plotClipId})`}>
        {visible.map((candle, offset) => {
          const x = xForOffset(offset);
          const yOpen = yForPrice(candle.o);
          const yClose = yForPrice(candle.c);
          const yHigh = yForPrice(candle.h);
          const yLow = yForPrice(candle.l);
          const up = candle.c >= candle.o;
          const color = up ? 'var(--up)' : 'var(--down)';
          const top = Math.min(yOpen, yClose);
          const height = Math.max(1, Math.abs(yClose - yOpen));
          const bodyX = clamp(x - bodyW / 2, 0, Math.max(0, plotW - bodyW));
          return (
            <g key={`c-${candle.t}`}>
              <line x1={x} x2={x} y1={yHigh} y2={yLow} stroke={color} strokeWidth={1} />
              <rect x={bodyX} y={top} width={bodyW} height={height} fill={color} rx={bodyW > 4 ? 0.8 : 0} />
            </g>
          );
        })}
      </g>
    </>
  );
});

export function CandleChart({ data, timeframe }: CandleChartProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const symbol = data.symbol;
  const candles = data.candles;
  const n = candles.length;

  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragRef = useRef<{ pointerId: number; startX: number; startEnd: number; moved: boolean } | null>(null);
  const pinchRef = useRef<{ startDist: number; startCount: number; startEnd: number } | null>(null);
  const previousLengthRef = useRef(n);

  const [width, setWidth] = useState(340);
  const [height, setHeight] = useState(BASE_CHART_HEIGHT);
  const [viewCount, setViewCount] = useState(() => defaultVisibleCount(n, timeframe));
  const [viewEnd, setViewEnd] = useState(n);
  const [tool, setTool] = useState<ChartTool>('pan');
  const [pendingAnchor, setPendingAnchor] = useState<Anchor | null>(null);
  const [textDraft, setTextDraft] = useState<{ anchor: Anchor; text: string } | null>(null);
  const [drawings, setDrawingsState] = useState<Drawing[]>(() => loadDrawings(symbol));
  const [clearArmed, setClearArmed] = useState(false);
  const [hover, setHover] = useState<{ index: number; y: number } | null>(null);

  const plotW = Math.max(120, width - AXIS_W);
  const usableH = Math.max(160, height - TOP_PAD - GAP - AXIS_BOTTOM);
  const volH = clamp(Math.round(usableH * 0.18), 44, 110);
  const priceH = Math.max(100, usableH - volH);
  const plotBottom = TOP_PAD + priceH;
  const volTop = plotBottom + GAP;
  const volBottom = volTop + volH;

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return undefined;
    const measure = () => {
      const nextWidth = Math.max(MIN_CHART_WIDTH, Math.round(element.clientWidth || 340));
      const nextHeight = Math.max(MIN_CHART_HEIGHT, Math.round(element.clientHeight || BASE_CHART_HEIGHT));
      setWidth((previous) => (previous === nextWidth ? previous : nextWidth));
      setHeight((previous) => (previous === nextHeight ? previous : nextHeight));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A silent price refresh can add a candle. Keep the right edge on the latest candle when it was there.
  useEffect(() => {
    const previousLength = previousLengthRef.current;
    if (previousLength === n) return;
    previousLengthRef.current = n;
    const minCount = Math.min(n, MIN_VISIBLE);
    setViewCount((count) => clamp(count, minCount, n));
    setViewEnd((end) => (end >= previousLength ? n : clamp(end, minCount, n)));
  }, [n]);

  const minCount = Math.min(n, MIN_VISIBLE);
  const count = clamp(viewCount, minCount, n);
  const end = clamp(viewEnd, count, n);
  const start = end - count;
  const visible = useMemo(() => candles.slice(start, end), [candles, start, end]);
  const cw = plotW / Math.max(1, count);

  const bounds = useMemo(() => {
    if (!visible.length) return { min: 0, max: 1, maxVol: 1 };
    let min = Infinity;
    let max = -Infinity;
    let maxVol = 0;
    for (const candle of visible) {
      min = Math.min(min, candle.l);
      max = Math.max(max, candle.h);
      if (candle.v > maxVol) maxVol = candle.v;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 1;
    }
    let span = max - min;
    if (span <= 0) span = max > 0 ? max * 0.01 : 1;
    const padding = span * 0.07;
    return { min: min - padding, max: max + padding, maxVol: maxVol > 0 ? maxVol : 1 };
  }, [visible]);

  const yForPrice = (price: number) => TOP_PAD + (1 - (price - bounds.min) / (bounds.max - bounds.min)) * priceH;
  const priceForY = (y: number) => bounds.min + (1 - (y - TOP_PAD) / priceH) * (bounds.max - bounds.min);
  const xForOffset = (offset: number) => (offset + 0.5) * cw;

  const findCandleIndex = useCallback(
    (t: number) => {
      if (!n) return 0;
      let low = 0;
      let high = n - 1;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (candles[mid].t < t) low = mid + 1;
        else high = mid;
      }
      if (low > 0 && Math.abs(candles[low - 1].t - t) <= Math.abs(candles[low].t - t)) return low - 1;
      return low;
    },
    [candles, n]
  );

  const svgPoint = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const scaleX = rect.width ? width / rect.width : 1;
    const scaleY = rect.height ? height / rect.height : 1;
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    };
  };

  const updateHover = (clientX: number, clientY: number) => {
    const point = svgPoint(clientX, clientY);
    if (!point) return;
    if (point.x < 0 || point.x > plotW) return;
    const y = clamp(point.y, TOP_PAD, plotBottom);
    const offset = clamp(Math.floor(point.x / cw), 0, count - 1);
    setHover({ index: start + offset, y });
  };

  const anchorFromPoint = (clientX: number, clientY: number): Anchor | null => {
    const point = svgPoint(clientX, clientY);
    if (!point) return null;
    const x = clamp(point.x, 0, plotW - 0.001);
    const y = clamp(point.y, TOP_PAD, plotBottom);
    const offset = clamp(Math.floor(x / cw), 0, count - 1);
    const candle = visible[offset];
    if (!candle) return null;
    return { t: candle.t, p: clamp(priceForY(y), bounds.min, bounds.max) };
  };

  const saveDrawings = (next: Drawing[]) => {
    const list = next.slice(-MAX_DRAWINGS);
    setDrawingsState(list);
    persistDrawings(symbol, list);
  };

  const handleDrawTap = (anchor: Anchor) => {
    if (tool === 'hline') {
      saveDrawings([...drawings, { id: makeId(), type: 'hline', p: anchor.p }]);
      setTool('pan');
      setPendingAnchor(null);
      return;
    }
    if (tool === 'text') {
      setTextDraft({ anchor, text: '' });
      setPendingAnchor(null);
      return;
    }
    if (tool === 'trend' || tool === 'rect') {
      if (!pendingAnchor) {
        setPendingAnchor(anchor);
        return;
      }
      if (tool === 'trend') {
        saveDrawings([
          ...drawings,
          { id: makeId(), type: 'trend', t1: pendingAnchor.t, p1: pendingAnchor.p, t2: anchor.t, p2: anchor.p },
        ]);
      } else {
        saveDrawings([
          ...drawings,
          { id: makeId(), type: 'rect', t1: pendingAnchor.t, p1: pendingAnchor.p, t2: anchor.t, p2: anchor.p },
        ]);
      }
      setPendingAnchor(null);
      setTool('pan');
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (tool !== 'pan') {
      event.preventDefault();
      updateHover(event.clientX, event.clientY);
      const anchor = anchorFromPoint(event.clientX, event.clientY);
      if (anchor) handleDrawTap(anchor);
      return;
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail when the pointer is already gone. Dragging inside the chart still works.
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    updateHover(event.clientX, event.clientY);
    if (pointersRef.current.size === 1) {
      dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startEnd: end, moved: false };
      pinchRef.current = null;
    } else if (pointersRef.current.size === 2) {
      const points = Array.from(pointersRef.current.values());
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      pinchRef.current = { startDist: Math.max(1, distance), startCount: count, startEnd: end };
      dragRef.current = null;
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (tool !== 'pan' || pointersRef.current.size === 0) {
      updateHover(event.clientX, event.clientY);
      if (tool !== 'pan') return;
    }
    if (pointersRef.current.has(event.pointerId)) {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (pointersRef.current.size >= 2 && pinchRef.current) {
      const points = Array.from(pointersRef.current.values());
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      const nextCount = clamp(
        Math.round(pinchRef.current.startCount * (pinchRef.current.startDist / Math.max(1, distance))),
        minCount,
        n
      );
      setViewCount(nextCount);
      setViewEnd(clamp(pinchRef.current.startEnd, nextCount, n));
      return;
    }
    const drag = dragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      const dx = event.clientX - drag.startX;
      if (Math.abs(dx) > 4) drag.moved = true;
      if (drag.moved) {
        const shift = Math.round(-dx / cw);
        setViewEnd(clamp(drag.startEnd + shift, count, n));
      }
      updateHover(event.clientX, event.clientY);
    }
  };

  const handlePointerEnd = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointersRef.current.delete(event.pointerId);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // The browser may have released the pointer already.
    }
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (dragRef.current && dragRef.current.pointerId === event.pointerId) {
      dragRef.current = null;
      if (pointersRef.current.size === 1) {
        const entry = Array.from(pointersRef.current.entries())[0];
        dragRef.current = {
          pointerId: entry[0],
          startX: entry[1].x,
          startEnd: end,
          moved: true,
        };
      }
    }
  };

  const handlePointerLeave = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'mouse' && pointersRef.current.size === 0) setHover(null);
  };

  // Mouse wheel zoom. A native listener with passive: false lets the chart stop the page from scrolling.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const scaleX = rect.width ? width / rect.width : 1;
      const px = clamp((event.clientX - rect.left) * scaleX, 0, plotW);
      const fraction = clamp(px / plotW, 0, 1);
      const factor = event.deltaY > 0 ? 1.18 : 1 / 1.18;
      const nextCount = clamp(Math.round(viewCount * factor), minCount, n);
      const anchorIndex = start + fraction * viewCount;
      const nextEnd = clamp(Math.round(anchorIndex + (1 - fraction) * nextCount), nextCount, n);
      setViewCount(nextCount);
      setViewEnd(nextEnd);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [width, plotW, viewCount, start, minCount, n]);

  const zoomBy = (factor: number) => {
    const nextCount = clamp(Math.round(count * factor), minCount, n);
    if (nextCount === count) return;
    setViewCount(nextCount);
    setViewEnd(end === n ? n : clamp(end, nextCount, n));
    if (hover) {
      const offset = hover.index - start;
      if (offset >= 0 && offset < count) {
        const fraction = offset / Math.max(1, count - 1);
        const nextStart = Math.round(end - nextCount);
        setHover({ ...hover, index: clamp(Math.round(nextStart + fraction * (nextCount - 1)), 0, n - 1) });
      }
    }
  };

  const chooseTool = (next: ChartTool) => {
    setPendingAnchor(null);
    setTextDraft(null);
    setClearArmed(false);
    setTool((previous) => (previous === next && next !== 'pan' ? 'pan' : next));
  };

  const saveTextNote = () => {
    if (!textDraft) return;
    const text = textDraft.text.trim().slice(0, MAX_NOTE_LENGTH);
    if (text) {
      saveDrawings([...drawings, { id: makeId(), type: 'text', t: textDraft.anchor.t, p: textDraft.anchor.p, text }]);
    }
    setTextDraft(null);
    setTool('pan');
  };

  const undoDrawing = () => {
    if (!drawings.length) return;
    saveDrawings(drawings.slice(0, -1));
    setPendingAnchor(null);
    setTextDraft(null);
    setClearArmed(false);
  };

  const clearDrawings = () => {
    if (!drawings.length) {
      setClearArmed(false);
      return;
    }
    if (!clearArmed) {
      setClearArmed(true);
      window.setTimeout(() => setClearArmed(false), 3000);
      return;
    }
    saveDrawings([]);
    setClearArmed(false);
    setPendingAnchor(null);
    setTextDraft(null);
  };

  if (!visible.length) {
    return <div className="chart-empty">No candle data is available for this timeframe.</div>;
  }

  const lastCandle = candles[n - 1];
  const lastUp = lastCandle.c >= lastCandle.o;
  const lastCloseY = yForPrice(lastCandle.c);
  const lastCloseVisible = lastCloseY >= TOP_PAD && lastCloseY <= plotBottom;

  const hoverOffset = hover ? hover.index - start : null;
  const hoverVisible = hover !== null && hoverOffset !== null && hoverOffset >= 0 && hoverOffset < count;
  const activeCandle: Candle =
    hoverVisible && hover ? candles[hover.index] || visible[count - 1] : lastCandle;
  const activeUp = activeCandle.c >= activeCandle.o;

  const priceTicks = Array.from({ length: 5 }, (_, index) => {
    const fraction = index / 4;
    return {
      y: TOP_PAD + fraction * priceH,
      price: bounds.max - fraction * (bounds.max - bounds.min),
    };
  });

  const timeTickCount = timeframe === '10s' ? 4 : 5;
  const timeTicks = Array.from({ length: timeTickCount }, (_, index) => {
    const offset = Math.round((index / (timeTickCount - 1)) * (count - 1));
    return { offset, index, candle: visible[offset] };
  });

  const bodyW = Math.max(1.4, Math.min(cw * 0.66, 18));
  const lastPriceText = fmtAxisPrice(lastCandle.c);
  const hoverPriceText = hover ? fmtAxisPrice(priceForY(hover.y)) : '';

  const drawingNodes = drawings.map((drawing) => {
    if (drawing.type === 'hline') {
      const y = yForPrice(drawing.p);
      if (y < TOP_PAD - 0.5 || y > plotBottom + 0.5) return null;
      return (
        <g key={drawing.id}>
          <line x1={0} x2={plotW} y1={y} y2={y} stroke={DRAW_COLOR} strokeWidth={1.4} strokeDasharray="6 4" />
          <rect
            x={plotW - 62}
            y={y - 8}
            width={58}
            height={16}
            rx={4}
            fill="rgba(7, 12, 21, 0.88)"
            stroke="rgba(245, 184, 74, 0.5)"
          />
          <text
            x={plotW - 33}
            y={y + 3.4}
            textAnchor="middle"
            fontSize={9.5}
            fill="#ffd48f"
            fontFamily="var(--font-mono)"
          >
            {fmtAxisPrice(drawing.p)}
          </text>
        </g>
      );
    }
    if (drawing.type === 'trend') {
      const offset1 = findCandleIndex(drawing.t1) - start;
      const offset2 = findCandleIndex(drawing.t2) - start;
      if (Math.max(offset1, offset2) < -1 || Math.min(offset1, offset2) > count) return null;
      const x1 = xForOffset(offset1);
      const x2 = xForOffset(offset2);
      const y1 = yForPrice(drawing.p1);
      const y2 = yForPrice(drawing.p2);
      return (
        <g key={drawing.id}>
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={DRAW_COLOR} strokeWidth={1.8} strokeLinecap="round" />
          <circle cx={x1} cy={y1} r={3} fill={DRAW_COLOR} />
          <circle cx={x2} cy={y2} r={3} fill={DRAW_COLOR} />
        </g>
      );
    }
    if (drawing.type === 'rect') {
      const offset1 = findCandleIndex(drawing.t1) - start;
      const offset2 = findCandleIndex(drawing.t2) - start;
      if (Math.max(offset1, offset2) < -1 || Math.min(offset1, offset2) > count) return null;
      const x1 = xForOffset(offset1);
      const x2 = xForOffset(offset2);
      const y1 = yForPrice(drawing.p1);
      const y2 = yForPrice(drawing.p2);
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      return (
        <rect
          key={drawing.id}
          x={left}
          y={top}
          width={Math.max(1, Math.abs(x2 - x1))}
          height={Math.max(1, Math.abs(y2 - y1))}
          fill="rgba(245, 184, 74, 0.11)"
          stroke={DRAW_COLOR}
          strokeWidth={1.5}
        />
      );
    }
    const offset = findCandleIndex(drawing.t) - start;
    if (offset < -1 || offset > count) return null;
    const rawX = xForOffset(offset);
    const rawY = yForPrice(drawing.p);
    const boxW = Math.min(plotW - 8, drawing.text.length * 6.2 + 14);
    const boxX = clamp(rawX - 4, 4, Math.max(4, plotW - boxW - 4));
    const boxY = clamp(rawY - 24, TOP_PAD + 2, plotBottom - 20);
    return (
      <g key={drawing.id}>
        <rect
          x={boxX}
          y={boxY}
          width={boxW}
          height={18}
          rx={5}
          fill="rgba(7, 12, 21, 0.86)"
          stroke="rgba(245, 184, 74, 0.5)"
        />
        <text
          x={boxX + 7}
          y={boxY + 12.6}
          fontSize={10.5}
          fontWeight={600}
          fill="#ffe0a3"
          fontFamily="var(--font-ui)"
        >
          {drawing.text}
        </text>
      </g>
    );
  });

  let pendingNode = null;
  if (pendingAnchor) {
    const offset = findCandleIndex(pendingAnchor.t) - start;
    const y = yForPrice(pendingAnchor.p);
    if (offset >= 0 && offset < count && y >= TOP_PAD && y <= plotBottom) {
      pendingNode = (
        <circle cx={xForOffset(offset)} cy={y} r={4.5} fill="rgba(91, 216, 255, 0.25)" stroke={DRAW_PENDING} strokeWidth={1.8} />
      );
    }
  }

  const toolButtons: { key: ChartTool; label: string; title: string; Icon: typeof Hand }[] = [
    { key: 'pan', label: 'Pan and zoom', title: 'Pan and zoom', Icon: Hand },
    { key: 'trend', label: 'Trend line', title: 'Trend line (tap two points)', Icon: Slash },
    { key: 'hline', label: 'Horizontal line', title: 'Horizontal line (tap a price)', Icon: Minus },
    { key: 'rect', label: 'Rectangle', title: 'Rectangle (tap two corners)', Icon: Square },
    { key: 'text', label: 'Text note', title: 'Text note (tap the chart)', Icon: Type },
  ];

  let hint = 'Drag to scroll · pinch or press + / − to zoom · hover or tap for OHLC';
  if (textDraft) hint = 'Type a note, then save it.';
  else if (tool === 'trend') hint = pendingAnchor ? 'Trend line: tap the end point.' : 'Trend line: tap the start point.';
  else if (tool === 'hline') hint = 'Horizontal line: tap the chart at a price.';
  else if (tool === 'rect') hint = pendingAnchor ? 'Rectangle: tap the opposite corner.' : 'Rectangle: tap the first corner.';
  else if (tool === 'text') hint = 'Text note: tap the chart where the note goes.';

  return (
    <div className="candle-chart">
      <div className="ohlc-bar" aria-label="Candle readout">
        <span className="ohlc-time">{fmtReadoutTime(activeCandle.t, timeframe)}</span>
        <span className="ohlc-item">
          <em>O</em>
          <strong>{fmtPrice(activeCandle.o, data.currency)}</strong>
        </span>
        <span className="ohlc-item">
          <em>H</em>
          <strong>{fmtPrice(activeCandle.h, data.currency)}</strong>
        </span>
        <span className="ohlc-item">
          <em>L</em>
          <strong>{fmtPrice(activeCandle.l, data.currency)}</strong>
        </span>
        <span className={`ohlc-item ${activeUp ? 'up' : 'down'}`}>
          <em>C</em>
          <strong>{fmtPrice(activeCandle.c, data.currency)}</strong>
        </span>
        <span className="ohlc-item">
          <em>Vol</em>
          <strong>{fmtCompact(activeCandle.v)}</strong>
        </span>
      </div>

      <div className="candle-stage" ref={stageRef}>
      <svg
        ref={svgRef}
        className="candle-svg"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${symbol} candlestick chart, ${timeframe} timeframe`}
        style={{ cursor: tool === 'pan' ? 'grab' : 'crosshair' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onPointerLeave={handlePointerLeave}
      >
        <defs>
          <clipPath id={`plot-clip-${uid}`}>
            <rect x={0} y={TOP_PAD} width={plotW} height={priceH} />
          </clipPath>
          <clipPath id={`vol-clip-${uid}`}>
            <rect x={0} y={volTop} width={plotW} height={volH} />
          </clipPath>
        </defs>

        <rect x={0} y={TOP_PAD} width={plotW} height={priceH} fill="rgba(7, 12, 21, 0.42)" />
        <rect x={0} y={volTop} width={plotW} height={volH} fill="rgba(7, 12, 21, 0.3)" />

        {priceTicks.map((tick, index) => (
          <g key={`price-${index}`}>
            <line
              x1={0}
              x2={plotW}
              y1={tick.y}
              y2={tick.y}
              stroke="rgba(148, 163, 184, 0.11)"
              strokeWidth={1}
              strokeDasharray="3 6"
            />
            <text
              x={plotW + 6}
              y={tick.y + 3.4}
              fontSize={9.5}
              fill="var(--muted)"
              fontFamily="var(--font-mono)"
            >
              {fmtAxisPrice(tick.price)}
            </text>
          </g>
        ))}

        {timeTicks.map((tick) => {
          const x = xForOffset(tick.offset);
          const textAnchor = tick.index === 0 ? 'start' : tick.index === timeTickCount - 1 ? 'end' : 'middle';
          const labelX = tick.index === 0 ? 2 : tick.index === timeTickCount - 1 ? plotW - 2 : x;
          return (
            <g key={`time-${tick.index}`}>
              <line
                x1={x}
                x2={x}
                y1={TOP_PAD}
                y2={volBottom}
                stroke="rgba(148, 163, 184, 0.075)"
                strokeWidth={1}
                strokeDasharray="2 8"
              />
              {tick.candle && (
                <text
                  x={labelX}
                  y={volBottom + 15}
                  textAnchor={textAnchor}
                  fontSize={9.5}
                  fill="var(--muted)"
                  fontFamily="var(--font-mono)"
                >
                  {fmtAxisTime(tick.candle.t, timeframe)}
                </text>
              )}
            </g>
          );
        })}

        <text
          x={plotW + 6}
          y={volTop + 10}
          fontSize={8.5}
          fill="var(--faint)"
          fontFamily="var(--font-mono)"
        >
          VOL
        </text>

        <CandleSeries
          visible={visible}
          bounds={bounds}
          plotW={plotW}
          priceH={priceH}
          volH={volH}
          volBottom={volBottom}
          cw={cw}
          bodyW={bodyW}
          plotClipId={`plot-clip-${uid}`}
          volClipId={`vol-clip-${uid}`}
        />

        <g clipPath={`url(#plot-clip-${uid})`} className="chart-drawings">
          {drawingNodes}
          {pendingNode}
        </g>

        {lastCloseVisible && (
          <g>
            <line
              x1={0}
              x2={plotW}
              y1={lastCloseY}
              y2={lastCloseY}
              stroke={lastUp ? 'var(--up)' : 'var(--down)'}
              strokeWidth={1}
              strokeDasharray="4 4"
              opacity={0.8}
            />
            <rect
              x={plotW + 2}
              y={clamp(lastCloseY - 8.5, TOP_PAD, plotBottom - 17)}
              width={AXIS_W - 5}
              height={17}
              rx={4}
              fill={lastUp ? 'var(--up)' : 'var(--down)'}
            />
            <text
              x={plotW + 4 + (AXIS_W - 9) / 2}
              y={clamp(lastCloseY - 8.5, TOP_PAD, plotBottom - 17) + 12}
              textAnchor="middle"
              fontSize={9.5}
              fontWeight={700}
              fill="#041018"
              fontFamily="var(--font-mono)"
            >
              {lastPriceText}
            </text>
          </g>
        )}

        {hover && hoverVisible && hoverOffset !== null && (
          <g pointerEvents="none">
            <line
              x1={xForOffset(hoverOffset)}
              x2={xForOffset(hoverOffset)}
              y1={TOP_PAD}
              y2={volBottom}
              stroke="rgba(226, 235, 248, 0.38)"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            <line
              x1={0}
              x2={plotW}
              y1={hover.y}
              y2={hover.y}
              stroke="rgba(226, 235, 248, 0.38)"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            <rect
              x={plotW + 2}
              y={clamp(hover.y - 8.5, TOP_PAD, plotBottom - 17)}
              width={AXIS_W - 5}
              height={17}
              rx={4}
              fill="var(--surface-3)"
              stroke="rgba(226, 235, 248, 0.35)"
            />
            <text
              x={plotW + 4 + (AXIS_W - 9) / 2}
              y={clamp(hover.y - 8.5, TOP_PAD, plotBottom - 17) + 12}
              textAnchor="middle"
              fontSize={9.5}
              fontWeight={600}
              fill="var(--text)"
              fontFamily="var(--font-mono)"
            >
              {hoverPriceText}
            </text>
            <rect
              x={clamp(xForOffset(hoverOffset) - 38, 0, plotW - 76)}
              y={volBottom + 3}
              width={76}
              height={16}
              rx={4}
              fill="var(--surface-3)"
              stroke="rgba(226, 235, 248, 0.28)"
            />
            <text
              x={clamp(xForOffset(hoverOffset) - 38, 0, plotW - 76) + 38}
              y={volBottom + 14.5}
              textAnchor="middle"
              fontSize={9}
              fill="var(--text)"
              fontFamily="var(--font-mono)"
            >
              {fmtReadoutTime(activeCandle.t, timeframe).replace(/, \d{4}$/, '')}
            </text>
          </g>
        )}
      </svg>
      </div>

      <div className="chart-draw-toolbar" role="toolbar" aria-label="Chart drawing tools">
        {toolButtons.map((item) => {
          const Icon = item.Icon;
          const active = tool === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`chart-tool-btn ${active ? 'active' : ''}`}
              onClick={() => chooseTool(item.key)}
              aria-label={item.label}
              aria-pressed={active}
              title={item.title}
            >
              <Icon size={16} />
            </button>
          );
        })}
        <span className="chart-tool-sep" aria-hidden="true" />
        <button
          type="button"
          className="chart-tool-btn"
          onClick={() => zoomBy(1 / 1.3)}
          disabled={count <= minCount}
          aria-label="Zoom in"
          title="Zoom in"
        >
          <ZoomIn size={16} />
        </button>
        <button
          type="button"
          className="chart-tool-btn"
          onClick={() => zoomBy(1.3)}
          disabled={count >= n}
          aria-label="Zoom out"
          title="Zoom out"
        >
          <ZoomOut size={16} />
        </button>
        <button
          type="button"
          className="chart-tool-btn"
          onClick={undoDrawing}
          disabled={drawings.length === 0}
          aria-label="Undo last drawing"
          title="Undo last drawing"
        >
          <Undo2 size={16} />
        </button>
        <button
          type="button"
          className={`chart-tool-btn ${clearArmed ? 'is-armed' : ''}`}
          onClick={clearDrawings}
          disabled={drawings.length === 0}
          aria-label={clearArmed ? 'Tap again to clear all drawings' : `Clear all drawings for ${symbol}`}
          title={clearArmed ? 'Tap again to clear all drawings' : 'Clear all drawings for this symbol'}
        >
          <Trash2 size={16} />
        </button>
      </div>

      {clearArmed && (
        <p className="chart-tool-hint is-warning" role="status">
          Tap Clear again to remove all {drawings.length} {drawings.length === 1 ? 'drawing' : 'drawings'} for {symbol}.
        </p>
      )}

      {textDraft ? (
        <form
          className="chart-text-editor"
          onSubmit={(event) => {
            event.preventDefault();
            saveTextNote();
          }}
        >
          <input
            type="text"
            value={textDraft.text}
            onChange={(event) => setTextDraft({ ...textDraft, text: event.target.value.slice(0, MAX_NOTE_LENGTH) })}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setTextDraft(null);
                setTool('pan');
              }
            }}
            placeholder="Note text"
            aria-label="Note text"
            maxLength={MAX_NOTE_LENGTH}
            autoFocus
          />
          <button type="submit" className="btn btn-primary btn-sm">
            Save
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setTextDraft(null);
              setTool('pan');
            }}
          >
            Cancel
          </button>
        </form>
      ) : (
        !clearArmed && (
          <p className="chart-tool-hint" role="status">
            {hint}
            {drawings.length > 0 ? ` · ${drawings.length} ${drawings.length === 1 ? 'drawing' : 'drawings'} saved on this device` : ''}
          </p>
        )
      )}
    </div>
  );
}
