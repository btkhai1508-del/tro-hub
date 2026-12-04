import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TrendingUp } from './AppIcons';
import { cn } from '../lib/utils';
import { areaPath, easeOutCubic, lerpSeries, phaseProgress, ratiosToPoints, smoothPath, springEase, trendRatios, trendX } from '../lib/trendChart';

export interface MonthTrendItem {
  month: string;
  dien: number;
  nuoc: number;
  tienDien?: number;
  tienNuoc?: number;
  doanhThu?: number;
  soNguoi?: number;
  soXe?: number;
}

interface ModernLineGraphProps {
  data: MonthTrendItem[];
  selectedMonth: string;
  onSelectMonth?: (month: string) => void;
}

// Use only real observations from the six months ending at selectedMonth.
function ensureSixMonthsTrend(rawList: MonthTrendItem[], targetMonth: string): MonthTrendItem[] {
  const parts = (targetMonth || '10/2026').split('/');
  const curM = parseInt(parts[0], 10) || 10;
  const curY = parseInt(parts[1], 10) || 2026;

  const result: MonthTrendItem[] = [];
  for (let i = 5; i >= 0; i--) {
    let m = curM - i;
    let y = curY;
    while (m <= 0) {
      m += 12;
      y -= 1;
    }
    const monthStr = `${String(m).padStart(2, '0')}/${y}`;
    const cleanStr = monthStr.replace('/', '');

    const found = rawList.find(item => {
      const im = String(item.month || '').trim();
      return im === monthStr || im.replace('/', '') === cleanStr || im === `Tháng ${monthStr}`;
    });

    if (found) {
      result.push({
        ...found,
        month: monthStr,
        dien: Number(found.dien || 0),
        nuoc: Number(found.nuoc || 0)
      });
    }
  }
  return result;
}

const SERIES = [
  { key: 'dien' as const, label: 'Điện (kWh)', unit: 'kWh', color: 'var(--trend-dien)', grad: 'dashTrendDien' },
  { key: 'nuoc' as const, label: 'Nước (m³)', unit: 'm³', color: 'var(--trend-nuoc)', grad: 'dashTrendNuoc' },
];

/*
 * Entrance timeline (ms from the moment the card scrolls into view), per chart; Nước starts SERIES_DELAY later.
 *   0–600     flat line draws left→right on the baseline; vertical grid lines grow (staggered); labels fade in
 *   600–1600  every point rises from the baseline to its value with a springy overshoot; area fades in with it
 *   1500–2100 markers, the focused value and the selected month's underline pop in
 * A later data / month-window change morphs the old curve into the new one (MORPH_MS, same spring), no redraw.
 */
const SERIES_DELAY = 120;
const DRAW = [0, 600] as const;
const GRID_STAGGER = 60;
const GRID_DUR = 380;
const TEXT = [0, 500] as const;
const RISE = [600, 1000] as const;
const AREA = [650, 700] as const;
const POP = [1500, 520] as const;
const UNDERLINE = [1600, 500] as const;
const INTRO_TOTAL = UNDERLINE[0] + UNDERLINE[1] + SERIES_DELAY + 40;
const MORPH_MS = 900;

function prefersReducedMotion(): boolean {
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/**
 * Tổng quan: electricity and water of the six months ending at the selected month as two small
 * stacked charts (each with its own y-scale) sharing one month axis.
 * The SVG is drawn at the box's real pixel width (measured), so labels keep their size on a phone.
 * Hover, tap or focus a month to see its values in both headers; clicking/Enter/Space selects that month.
 * It animates in once when first scrolled into view (only SVG attributes change, driven by requestAnimationFrame);
 * input is never blocked, and prefers-reduced-motion shows the final state at once.
 */
/** "07/2026" -> "7/2026" (no leading zero). */
const monthShort = (m: string) => m.replace(/^0(\d)\//, '$1/');

export function ModernLineGraph({ data, selectedMonth, onSelectMonth }: ModernLineGraphProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [boxWidth, setBoxWidth] = useState(860);
  const [reduceMotion, setReduceMotion] = useState(prefersReducedMotion);
  // null: waiting to scroll into view; a number: performance.now() when the entrance began.
  const [introStart, setIntroStart] = useState<number | null>(null);
  const [introDone, setIntroDone] = useState(false);
  const [morph, setMorph] = useState<{ from: number[][]; start: number } | null>(null);
  const [now, setNow] = useState(0);
  const observerRef = useRef<ResizeObserver | null>(null);
  const ioRef = useRef<IntersectionObserver | null>(null);
  // Callback ref: the box mounts only once there is data, and is hidden inside a closed disclosure on phones.
  const boxRef = useCallback((el: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    ioRef.current?.disconnect();
    ioRef.current = null;
    if (!el) return;
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(([entry]) => {
        const w = Math.round(entry.contentRect.width);
        if (w > 0) setBoxWidth(w);
      });
      ro.observe(el);
      observerRef.current = ro;
    }
    if (typeof IntersectionObserver === 'undefined') { setIntroDone(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setIntroStart((s) => s ?? performance.now());
        io.disconnect();
      }
    }, { threshold: 0.3 });
    io.observe(el);
    ioRef.current = io;
  }, []);
  useEffect(() => () => { observerRef.current?.disconnect(); ioRef.current?.disconnect(); }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduceMotion(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);

  const fmt = (n: number) => Number(n || 0).toLocaleString('vi-VN');

  // Missing periods stay absent; never invent financial or usage data.
  const sixMonths = useMemo(() => ensureSixMonthsTrend(data || [], selectedMonth), [data, selectedMonth]);
  const n = sixMonths.length;

  // Target heights (0 = baseline … 1 = top) of each series; the animation interpolates these, not pixels,
  // so a resize mid-animation simply redraws at the new size.
  const targets = useMemo(() => SERIES.map((s) => trendRatios(sixMonths.map((d) => Number(d[s.key]) || 0))), [sixMonths]);
  const dataKey = useMemo(() => sixMonths.map((d) => `${d.month}:${d.dien}:${d.nuoc}`).join('|'), [sixMonths]);

  // ---- animation clock ----
  const settled = reduceMotion || introDone;
  const introT = settled ? Infinity : introStart === null ? 0 : Math.max(0, now - introStart);
  const morphT = morph && !reduceMotion ? Math.max(0, now - morph.start) : Infinity;
  const animating = !reduceMotion && ((introStart !== null && !introDone) || morph !== null);

  useEffect(() => {
    if (!animating) return;
    let id = requestAnimationFrame(function tick(t) {
      setNow(Math.max(t, performance.now()));
      id = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(id);
  }, [animating]);

  useEffect(() => {
    if (introStart !== null && !introDone && now - introStart >= INTRO_TOTAL) setIntroDone(true);
    if (morph && now - morph.start >= MORPH_MS) setMorph(null);
  }, [now, introStart, introDone, morph]);

  // Heights on screen this frame (kept so a data change can morph from wherever the curve is now).
  const shownRef = useRef<number[][]>([]);
  const prevKeyRef = useRef(dataKey);
  useEffect(() => {
    if (prevKeyRef.current === dataKey) return;
    prevKeyRef.current = dataKey;
    if (introDone && !reduceMotion) {
      const t = performance.now();
      setMorph({ from: shownRef.current, start: t });
      setNow(t);
    }
  }, [dataKey, introDone, reduceMotion]);

  // Geometry (real pixels). Each chart: header row, plot; month labels once, under the bottom chart.
  const narrow = boxWidth < 520;
  const width = Math.max(260, boxWidth);
  const padX = narrow ? 28 : 32; // room for the M/YYYY labels at both ends
  const x0 = padX;
  const x1 = width - padX;
  const headerH = 20;
  const plotH = narrow ? 92 : 108;
  const gapBetween = 22;
  const axisH = 30;
  const chartTop = (k: number) => k * (headerH + 8 + plotH + gapBetween);
  const plotTop = (k: number) => chartTop(k) + headerH + 8;
  const plotBottom = (k: number) => plotTop(k) + plotH;
  const height = plotBottom(1) + axisH;

  const charts = SERIES.map((s, k) => {
    const values = sixMonths.map((d) => Number(d[s.key]) || 0);
    const tl = introT - k * SERIES_DELAY; // this chart's own timeline
    let ratios: number[];
    if (morph && Number.isFinite(morphT)) ratios = lerpSeries(morph.from[k] ?? [], targets[k], springEase(phaseProgress(morphT, 0, MORPH_MS)));
    else ratios = lerpSeries([], targets[k], springEase(phaseProgress(tl, RISE[0], RISE[1])));
    // 6px inset so the line and its dot never touch the top grid line or baseline.
    const points = ratiosToPoints(ratios, x0, x1, plotTop(k) + 6, plotBottom(k) - 2);
    return {
      ...s, k, values, ratios, points, line: smoothPath(points), area: areaPath(points, plotBottom(k)),
      draw: easeOutCubic(phaseProgress(tl, DRAW[0], DRAW[1] - DRAW[0])),
      text: easeOutCubic(phaseProgress(tl, TEXT[0], TEXT[1] - TEXT[0])),
      area01: easeOutCubic(phaseProgress(tl, AREA[0], AREA[1])),
      pop: springEase(phaseProgress(tl, POP[0], POP[1])),
      grid: (i: number) => easeOutCubic(phaseProgress(tl, i * GRID_STAGGER, GRID_DUR)),
    };
  });
  shownRef.current = charts.map((c) => c.ratios);
  const axisText = charts[0].text;
  const underline = springEase(phaseProgress(introT, UNDERLINE[0], UNDERLINE[1]));
  const markersPop = charts.map((c) => c.pop);

  const selectedIndex = sixMonths.findIndex((d) => d.month === selectedMonth);
  const activeIndex = hoveredIndex !== null && hoveredIndex < n ? hoveredIndex : selectedIndex >= 0 ? selectedIndex : n - 1;
  const activeItem = sixMonths[activeIndex];
  const activeX = trendX(activeIndex, n, x0, x1);
  const step = n > 1 ? (x1 - x0) / (n - 1) : x1 - x0;
  const hitW = Math.max(44, Math.min(step, 96));

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / (rect.width || 1)) * width;
    let closest = 0;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const diff = Math.abs(trendX(i, n, x0, x1) - svgX);
      if (diff < best) { best = diff; closest = i; }
    }
    setHoveredIndex(closest);
  };

  const select = (month: string) => { if (onSelectMonth && month !== selectedMonth) onSelectMonth(month); };
  const op = (v: number) => (v >= 1 ? undefined : Math.max(0, Math.min(1, v)).toFixed(3));

  return (
    <div className="dash-trend w-full flex flex-col space-y-4">
      <div className="flex items-center gap-3 min-w-0 pb-3 border-b border-neutral-100 dark:border-neutral-800">
        <div className="icon-plate w-12 h-12 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-white flex items-center justify-center shadow-xs shrink-0">
          <TrendingUp size={30} />
        </div>
        <div className="min-w-0">
          <h3 className="type-h4 text-neutral-900 dark:text-white font-bold">Biểu đồ tiêu thụ Điện & Nước</h3>
          <p className="text-xs text-neutral-600 mt-0.5 dark:text-neutral-300">
            {activeItem ? <>Sáu tháng gần nhất · đang xem <span className="font-num font-semibold whitespace-nowrap">tháng {activeItem.month}</span></> : 'Diễn biến chỉ số qua các chu kỳ tháng'}
          </p>
        </div>
      </div>

      {n > 0 ? (
      <div ref={boxRef} className="relative w-full select-none">
        <svg role="group" aria-label="Xu hướng điện và nước theo kỳ"
          viewBox={`0 0 ${width} ${height}`}
          width="100%" height={height}
          className={cn('block overflow-visible', animating && 'is-animating')}
          data-anim={settled ? 'done' : introStart === null ? 'waiting' : 'running'}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoveredIndex(null)}
        >
          <defs>
            {charts.map((c) => (
              <linearGradient key={c.grad} id={c.grad} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: c.color, stopOpacity: 0.32 }} />
                <stop offset="100%" style={{ stopColor: c.color, stopOpacity: 0 }} />
              </linearGradient>
            ))}
            {/* Soft halo in the line's own colour. User-space region: a flat line has a zero-height box. */}
            <filter id="dashTrendGlow" filterUnits="userSpaceOnUse" x={0} y={-20} width={width} height={height + 40}>
              <feGaussianBlur stdDeviation="3" />
            </filter>
          </defs>

          {charts.map((c) => {
            const top = plotTop(c.k);
            const bottom = plotBottom(c.k);
            const value = activeItem ? Number(activeItem[c.key]) || 0 : 0;
            const drawing = c.draw < 1;
            const dash = drawing ? { pathLength: 1, strokeDasharray: '1 1', strokeDashoffset: (1 - c.draw).toFixed(4) } : {};
            return (
              <g key={c.key} aria-hidden="true">
                {/* Header: label left, focused month's value right (pops in last) */}
                <text x={2} y={chartTop(c.k) + 14} fontSize="12.5" fontWeight="500" className="dash-trend-ink2" opacity={op(c.text)}>{c.label}</text>
                <g transform={c.pop >= 1 ? `translate(${width - 2} ${chartTop(c.k) + 14})` : `translate(${width - 2} ${chartTop(c.k) + 14}) scale(${Math.max(0, c.pop).toFixed(3)})`} opacity={op(c.pop)}>
                  <text x={0} y={0} textAnchor="end" fontSize="14" fontWeight="700" className="dash-trend-ink font-num">{fmt(value)}</text>
                </g>
                {/* Axes: x baseline and y line on the left; month verticals are dashed and grow up one by one */}
                {sixMonths.map((item, i) => {
                  const g = c.grid(i);
                  if (g <= 0) return null;
                  const x = trendX(i, n, x0, x1);
                  return <line key={item.month} x1={x} x2={x} y1={bottom} y2={bottom - plotH * g} className="dash-trend-vgrid" strokeWidth="1" strokeDasharray="3 4" />;
                })}
                <line x1={x0 - 6} x2={x1 + 6} y1={bottom} y2={bottom} className="dash-trend-base" strokeWidth="1" />
                <line x1={x0 - 6} x2={x0 - 6} y1={top} y2={bottom} className="dash-trend-base" strokeWidth="1" />
                {c.area && c.area01 > 0 && <path d={c.area} fill={`url(#${c.grad})`} opacity={op(c.area01)} />}
                {n > 1 && c.draw > 0 && <>
                  <path d={c.line} fill="none" style={{ stroke: c.color }} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"
                    filter="url(#dashTrendGlow)" className="dash-trend-glow" {...dash} />
                  <path d={c.line} fill="none" style={{ stroke: c.color }} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...dash} />
                </>}
                {/* A small dot on every month's point. */}
                {c.pop > 0 && c.points.map((pt, i) => (
                  <circle key={`d${i}`} cx={pt.x} cy={pt.y} r={2.5 * Math.min(1, Math.max(0, c.pop))} style={{ fill: c.color }} className="dash-trend-dot-sm" />
                ))}
                {/* Phones have no hover: every month's value is written above its point (below it when the point is near the top). */}
                {narrow && c.pop > 0 && c.points.map((pt, i) => {
                  const above = pt.y - 12 >= top + 10;
                  return (
                    <text key={i} x={pt.x} y={above ? pt.y - 12 : pt.y + 20} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
                      fontSize="10.5" fontWeight={i === activeIndex ? 700 : 500} className={`${i === activeIndex ? 'dash-trend-ink' : 'dash-trend-ink2'} font-num`} opacity={op(c.pop)}>
                      {fmt(c.values[i])}
                    </text>
                  );
                })}
              </g>
            );
          })}

          {/* Crosshair: one dashed segment inside each chart's plot (not one line through both), with a dot on each line */}
          <g aria-hidden="true" className="dash-trend-cursor" style={{ transform: `translateX(${activeX.toFixed(1)}px)` }} opacity={op(markersPop[0])}>
            {charts.map((c) => (
              <line key={c.key} x1={0} x2={0} y1={plotTop(c.k)} y2={plotBottom(c.k)} className="dash-trend-cross" data-testid={`trend-cross-${c.key}`} strokeWidth="1" />
            ))}
          </g>
          {charts.map((c, k) => {
            const p = c.points[activeIndex];
            if (!p || markersPop[k] <= 0) return null;
            const s = markersPop[k];
            return (
              <g key={c.key} aria-hidden="true" className="dash-trend-cursor" style={{ transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)${s < 1 ? ` scale(${s.toFixed(3)})` : ''}` }}>
                <circle r="9" style={{ fill: c.color }} opacity="0.18" />
                <circle r="4.5" style={{ fill: c.color }} className="dash-trend-dot" strokeWidth="2" />
              </g>
            );
          })}

          {/* Month labels (MM) and per-month hit targets spanning both charts */}
          {sixMonths.map((item, idx) => {
            const cx = trendX(idx, n, x0, x1);
            const isSelected = item.month === selectedMonth;
            const isActive = idx === activeIndex;
            const labelY = plotBottom(1) + 19;
            const fade = easeOutCubic(phaseProgress(introT, 40 * idx, 420));
            const uw = 18 * Math.max(0, underline);
            return (
              <g
                key={item.month}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                aria-label={`Tháng ${item.month}: điện ${fmt(item.dien)} kWh, nước ${fmt(item.nuoc)} m³`}
                className="cursor-pointer outline-none dash-trend-point"
                onClick={() => { setHoveredIndex(idx); select(item.month); }}
                onFocus={() => setHoveredIndex(idx)}
                onBlur={() => setHoveredIndex(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(item.month); }
                }}
              >
                <g opacity={op(Math.min(fade, axisText))}>
                  {isSelected && <rect x={cx - 27} y={labelY - 14} width={54} height={20} rx={10} className="dash-trend-pill" />}
                  <text x={cx} y={labelY} textAnchor="middle" fontSize={narrow ? 10.5 : 11.5} fontWeight={isSelected || isActive ? 700 : 500}
                    className={cn('font-num', isSelected ? 'dash-trend-pill-ink' : isActive ? 'dash-trend-ink' : 'dash-trend-ink2')}>
                    {monthShort(item.month)}
                  </text>
                </g>
                {/* Selected month: underline in the two series' colours, growing from the centre */}
                {isSelected && uw > 0 && <>
                  <rect x={cx - uw / 2} y={labelY + 9} width={uw / 2} height={2.5} rx={1.25} style={{ fill: 'var(--trend-dien)' }} />
                  <rect x={cx} y={labelY + 9} width={uw / 2} height={2.5} rx={1.25} style={{ fill: 'var(--trend-nuoc)' }} />
                </>}
                <rect x={cx - hitW / 2} y={0} width={hitW} height={height} rx={10} fill="transparent" className="dash-trend-hit" />
              </g>
            );
          })}
        </svg>
      </div>
      ) : <div role="status" className="kit-data-surface rounded-2xl p-6 text-center"><p className="apple-headline kit-text-primary">Chưa có dữ liệu biểu đồ</p><p className="mt-1 apple-callout kit-text-secondary">Số liệu điện và nước sẽ hiển thị khi được cập nhật cho kỳ này.</p></div>}
    </div>
  );
}
