import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TrendingUp } from './AppIcons';
import { cn } from '../lib/utils';
import { areaPath, smoothPath, trendPoints, trendX } from '../lib/trendChart';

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

/**
 * Tổng quan: electricity and water of the six months ending at the selected month as two small
 * stacked charts (each with its own y-scale) sharing one month axis.
 * The SVG is drawn at the box's real pixel width (measured), so labels keep their size on a phone.
 * Hover, tap or focus a month to see its values in both headers; clicking/Enter/Space selects that month.
 */
export function ModernLineGraph({ data, selectedMonth, onSelectMonth }: ModernLineGraphProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [boxWidth, setBoxWidth] = useState(860);
  const observerRef = useRef<ResizeObserver | null>(null);
  // Callback ref: the box mounts only once there is data, and is hidden inside a closed disclosure on phones.
  const boxRef = useCallback((el: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (w > 0) setBoxWidth(w);
    });
    ro.observe(el);
    observerRef.current = ro;
  }, []);
  useEffect(() => () => observerRef.current?.disconnect(), []);

  const fmt = (n: number) => Number(n || 0).toLocaleString('vi-VN');

  // Missing periods stay absent; never invent financial or usage data.
  const sixMonths = useMemo(() => ensureSixMonthsTrend(data || [], selectedMonth), [data, selectedMonth]);
  const n = sixMonths.length;

  // Geometry (real pixels). Each chart: header row, plot; month labels once, under the bottom chart.
  const narrow = boxWidth < 520;
  const width = Math.max(260, boxWidth);
  const padX = narrow ? 16 : 22;
  const x0 = padX;
  const x1 = width - padX;
  const headerH = 20;
  const plotH = narrow ? 92 : 108;
  const gapBetween = 22;
  const axisH = 28;
  const chartTop = (k: number) => k * (headerH + 8 + plotH + gapBetween);
  const plotTop = (k: number) => chartTop(k) + headerH + 8;
  const plotBottom = (k: number) => plotTop(k) + plotH;
  const height = plotBottom(1) + axisH;

  const charts = SERIES.map((s, k) => {
    const values = sixMonths.map((d) => Number(d[s.key]) || 0);
    // 6px inset so the line and its dot never touch the top grid line or baseline.
    const points = trendPoints(values, x0, x1, plotTop(k) + 6, plotBottom(k) - 2);
    return { ...s, k, values, points, line: smoothPath(points), area: areaPath(points, plotBottom(k)) };
  });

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

  return (
    <div className="dash-trend w-full flex flex-col space-y-4">
      <div className="flex items-center gap-3 min-w-0 pb-3 border-b border-neutral-100 dark:border-neutral-800">
        <div className="icon-plate w-10 h-10 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-white flex items-center justify-center shadow-xs shrink-0">
          <TrendingUp size={22} />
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
          className="block overflow-visible"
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
          </defs>

          {charts.map((c) => {
            const top = plotTop(c.k);
            const bottom = plotBottom(c.k);
            const value = activeItem ? Number(activeItem[c.key]) || 0 : 0;
            return (
              <g key={c.key} aria-hidden="true">
                {/* Header: label left, focused month's value right */}
                <text x={2} y={chartTop(c.k) + 14} fontSize="12.5" fontWeight="500" className="dash-trend-ink2">{c.label}</text>
                <text x={width - 2} y={chartTop(c.k) + 14} textAnchor="end" fontSize="14" fontWeight="700" className="dash-trend-ink font-num">{fmt(value)}</text>
                {/* Recessive grid: three faint lines plus the baseline */}
                {[0, 1, 2].map((g) => {
                  const y = top + (plotH * g) / 3;
                  return <line key={g} x1={x0 - 6} x2={x1 + 6} y1={y} y2={y} className="dash-trend-grid" strokeWidth="1" />;
                })}
                <line x1={x0 - 6} x2={x1 + 6} y1={bottom} y2={bottom} className="dash-trend-base" strokeWidth="1" />
                {c.area && <path d={c.area} fill={`url(#${c.grad})`} />}
                {n > 1 && <path d={c.line} fill="none" style={{ stroke: c.color }} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
              </g>
            );
          })}

          {/* Shared crosshair across both charts with a dot on each line */}
          <g aria-hidden="true" className="dash-trend-cursor" style={{ transform: `translateX(${activeX.toFixed(1)}px)` }}>
            <line x1={0} x2={0} y1={plotTop(0) - 2} y2={plotBottom(1)} className="dash-trend-cross" strokeWidth="1" />
          </g>
          {charts.map((c) => {
            const p = c.points[activeIndex];
            if (!p) return null;
            return (
              <g key={c.key} aria-hidden="true" className="dash-trend-cursor" style={{ transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)` }}>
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
                {isSelected && <rect x={cx - 17} y={labelY - 14} width={34} height={20} rx={10} className="dash-trend-pill" />}
                <text x={cx} y={labelY} textAnchor="middle" fontSize="11.5" fontWeight={isSelected || isActive ? 700 : 500}
                  className={cn('font-num', isSelected ? 'dash-trend-pill-ink' : isActive ? 'dash-trend-ink' : 'dash-trend-ink2')}>
                  {item.month.slice(0, 2)}
                </text>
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
