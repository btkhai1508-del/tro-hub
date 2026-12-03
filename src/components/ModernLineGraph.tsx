import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TrendingUp, Zap, Droplet } from './AppIcons';
import { cn } from '../lib/utils';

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

// Generate smooth cubic bezier SVG path from a series of 2D points
function generateSmoothCurve(points: { x: number; y: number }[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = i > 0 ? points[i - 1] : points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = i < points.length - 2 ? points[i + 2] : p2;

    const dx1 = (p2.x - p0.x) * 0.18;
    const dy1 = (p2.y - p0.y) * 0.18;
    const dx2 = (p3.x - p1.x) * 0.18;
    const dy2 = (p3.y - p1.y) * 0.18;

    const cp1x = p1.x + dx1;
    const cp1y = p1.y + dy1;
    const cp2x = p2.x - dx2;
    const cp2y = p2.y - dy2;

    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

// Generate closed area path for smooth gradient fill under the curve
function generateAreaPath(points: { x: number; y: number }[], baseY: number): string {
  if (points.length < 2) return '';
  const curve = generateSmoothCurve(points);
  const firstX = points[0].x.toFixed(1);
  const lastX = points[points.length - 1].x.toFixed(1);
  return `${curve} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`;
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

/**
 * Tổng quan: electricity and water of the six months ending at the selected month as two smooth lines.
 * The SVG is drawn at the box's real pixel width (measured), so labels keep their size on a phone.
 * Hover, tap or focus a month to see its values; clicking/Enter selects that month.
 */
export function ModernLineGraph({ data, selectedMonth, onSelectMonth }: ModernLineGraphProps) {
  const [activeFilter, setActiveFilter] = useState<'all' | 'dien' | 'nuoc'>('all');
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
  const sixMonths = useMemo(() => {
    return ensureSixMonthsTrend(data || [], selectedMonth);
  }, [data, selectedMonth]);

  // Dimensions
  const narrow = boxWidth < 520;
  const svgWidth = Math.max(280, boxWidth);
  const svgHeight = narrow ? 230 : 270;
  const leftPad = narrow ? 30 : 56;
  const rightPad = narrow ? 30 : 56;
  const topPad = 34;
  const bottomPad = 44;
  const plotWidth = svgWidth - leftPad - rightPad;
  const plotHeight = svgHeight - topPad - bottomPad;
  const baseY = svgHeight - bottomPad;

  // Scales
  const dienValues = sixMonths.map(d => d.dien);
  const nuocValues = sixMonths.map(d => d.nuoc);

  const rawMinDien = Math.min(...dienValues);
  const rawMaxDien = Math.max(...dienValues);
  const minDien = Math.max(0, Math.floor(rawMinDien * 0.92));
  const maxDien = Math.max(minDien + 1, Math.ceil(rawMaxDien * 1.08));

  const rawMinNuoc = Math.min(...nuocValues);
  const rawMaxNuoc = Math.max(...nuocValues);
  const minNuoc = Math.max(0, Math.floor(rawMinNuoc * 0.90));
  const maxNuoc = Math.max(minNuoc + 1, Math.ceil(rawMaxNuoc * 1.10));

  // X coordinate
  const getX = (index: number) => {
    return leftPad + (plotWidth / Math.max(1, sixMonths.length - 1)) * index;
  };

  // Y coordinates
  const getYDien = (val: number) => {
    const ratio = (val - minDien) / (maxDien - minDien || 1);
    return baseY - ratio * plotHeight;
  };

  const getYNuoc = (val: number) => {
    const ratio = (val - minNuoc) / (maxNuoc - minNuoc || 1);
    return baseY - ratio * plotHeight;
  };

  // Points arrays
  const dienPoints = sixMonths.map((d, i) => ({ x: getX(i), y: getYDien(d.dien) }));
  const nuocPoints = sixMonths.map((d, i) => ({ x: getX(i), y: getYNuoc(d.nuoc) }));

  // Paths
  const dienCurve = generateSmoothCurve(dienPoints);
  const nuocCurve = generateSmoothCurve(nuocPoints);
  const dienArea = generateAreaPath(dienPoints, baseY);
  const nuocArea = generateAreaPath(nuocPoints, baseY);

  // Currently focused item (hovered or latest selected)
  const activeIndex = hoveredIndex !== null 
    ? hoveredIndex 
    : Math.max(0, sixMonths.findIndex(d => d.month === selectedMonth));

  // Mouse move handler to find closest month
  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const clientX = e.clientX - rect.left;
    const ratioX = clientX / rect.width;
    const svgX = ratioX * svgWidth;

    let closestIdx = 0;
    let minDiff = Infinity;
    sixMonths.forEach((_, i) => {
      const diff = Math.abs(getX(i) - svgX);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = i;
      }
    });
    setHoveredIndex(closestIdx);
  };

  return (
    <div className="w-full flex flex-col space-y-4">
      {/* Header with Title & Legend Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-neutral-100 dark:border-neutral-800">
        <div className="flex items-center gap-3 min-w-0">
          <div className="icon-plate w-10 h-10 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-white flex items-center justify-center shadow-xs">
            <TrendingUp size={22} />
          </div>
          <div>
            <h3 className="type-h4 text-neutral-900 dark:text-white font-bold">
              Biểu đồ tiêu thụ Điện & Nước
            </h3>
            <p className="text-xs text-neutral-600 mt-0.5 dark:text-neutral-300">
              Diễn biến chỉ số qua các chu kỳ tháng
            </p>
          </div>
        </div>

        {/* View Mode Filters */}
        <div className="flex items-center gap-1.5 p-1 bg-neutral-100 dark:bg-neutral-800/80 rounded-2xl border border-neutral-200/60 dark:border-neutral-700/60">
          <button
            type="button"
            aria-pressed={activeFilter === 'all'} onClick={() => setActiveFilter('all')}
            className={cn(
              "min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500",
              activeFilter === 'all'
                ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 shadow-xs"
                : "text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white"
            )}
          >
            <span>Tất cả</span>
          </button>

          <button
            type="button"
            aria-pressed={activeFilter === 'dien'} onClick={() => setActiveFilter('dien')}
            className={cn(
              "min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500",
              activeFilter === 'dien'
                ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 shadow-xs"
                : "text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white"
            )}
          >
            <Zap size={13} className={activeFilter === 'dien' ? "text-white dark:text-neutral-900" : "text-neutral-900 dark:text-white"} />
            <span>Điện (kWh)</span>
          </button>

          <button
            type="button"
            aria-pressed={activeFilter === 'nuoc'} onClick={() => setActiveFilter('nuoc')}
            className={cn(
              "min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500",
              activeFilter === 'nuoc'
                ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 shadow-xs"
                : "text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white"
            )}
          >
            <Droplet size={13} className={activeFilter === 'nuoc' ? "text-white dark:text-neutral-900" : "text-neutral-900 dark:text-white"} />
            <span>Nước (m³)</span>
          </button>
        </div>
      </div>

      {sixMonths.length > 0 ? <>
      {/* SVG Canvas Container */}
      <div ref={boxRef} className="relative w-full bg-neutral-50/60 dark:bg-neutral-900/50 rounded-2xl border border-neutral-200/50 dark:border-neutral-800/80 overflow-hidden select-none">
        <svg role="group" aria-label="Xu hướng điện và nước theo kỳ"
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          width="100%" height={svgHeight}
          className="block cursor-crosshair overflow-visible"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoveredIndex(null)}
        >
          <defs>
            {/* Amber gradient for Electricity */}
            <linearGradient id="modernDienGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.30" />
              <stop offset="60%" stopColor="#f59e0b" stopOpacity="0.08" />
              <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.00" />
            </linearGradient>

            {/* Blue gradient for Water */}
            <linearGradient id="modernNuocGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2563eb" stopOpacity="0.25" />
              <stop offset="60%" stopColor="#2563eb" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#2563eb" stopOpacity="0.00" />
            </linearGradient>

            {/* Drop shadow filter for active point */}
            <filter id="pointGlow" x="-50%" y="-50%" width="200%" height="200%">
              <feDropShadow dx="0" dy="2" stdDeviation="3" floodOpacity="0.35" />
            </filter>
          </defs>

          {/* Horizontal Grid lines */}
          {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
            const y = topPad + plotHeight * ratio;
            return (
              <g key={idx}>
                <line
                  x1={leftPad}
                  y1={y}
                  x2={svgWidth - rightPad}
                  y2={y}
                  className="stroke-neutral-200/70 dark:stroke-neutral-800"
                  strokeDasharray="4,4"
                  strokeWidth="1"
                />
              </g>
            );
          })}

          {/* Baseline axis */}
          <line
            x1={leftPad}
            y1={baseY}
            x2={svgWidth - rightPad}
            y2={baseY}
            className="stroke-neutral-300 dark:stroke-neutral-700"
            strokeWidth="1.2"
          />

          {/* Hover Indicator Vertical Line */}
          {activeIndex !== null && (
            <line
              x1={getX(activeIndex)}
              y1={topPad - 10}
              x2={getX(activeIndex)}
              y2={baseY}
              className="stroke-neutral-400 dark:stroke-neutral-500"
              strokeDasharray="3,3"
              strokeWidth="1.5"
            />
          )}

          {/* Area Fills */}
          {(activeFilter === 'all' || activeFilter === 'dien') && (
            <path
              d={dienArea}
              fill="url(#modernDienGradient)"
              className="transition-opacity duration-300"
            />
          )}

          {(activeFilter === 'all' || activeFilter === 'nuoc') && (
            <path
              d={nuocArea}
              fill="url(#modernNuocGradient)"
              className="transition-opacity duration-300"
            />
          )}

          {/* Smooth Curves */}
          {(activeFilter === 'all' || activeFilter === 'dien') && (
            <path
              d={dienCurve}
              fill="none"
              stroke="#f59e0b"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="drop-shadow-xs"
            />
          )}

          {(activeFilter === 'all' || activeFilter === 'nuoc') && (
            <path
              d={nuocCurve}
              fill="none"
              stroke="#2563eb"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="drop-shadow-xs"
            />
          )}

          {/* Data Points and Value Badges */}
          {sixMonths.map((item, idx) => {
            const cx = getX(idx);
            const dy = getYDien(item.dien);
            const wy = getYNuoc(item.nuoc);
            const isHovered = activeIndex === idx;

            return (
              <g
                key={idx}
                role="button"
                tabIndex={0}
                aria-pressed={item.month === selectedMonth}
                aria-label={`Tháng ${item.month}: điện ${fmt(item.dien)} kWh, nước ${fmt(item.nuoc)} m³`}
                className="cursor-pointer outline-none dash-trend-point"
                onClick={() => { setHoveredIndex(idx); if (onSelectMonth && item.month !== selectedMonth) onSelectMonth(item.month); }}
                onFocus={() => setHoveredIndex(idx)}
                onBlur={() => setHoveredIndex(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (onSelectMonth && item.month !== selectedMonth) onSelectMonth(item.month); }
                }}
              >
                {/* Tap target: the whole column of this month */}
                <rect x={cx - Math.min(40, plotWidth / Math.max(1, sixMonths.length - 1) / 2)} y={topPad - 20} width={Math.min(80, plotWidth / Math.max(1, sixMonths.length - 1))} height={baseY - topPad + 52} fill="transparent" className="dash-trend-hit" />
                {/* Month Label on X-axis */}
                <g>
                  {isHovered && (
                    <rect
                      x={cx - 27}
                      y={baseY + 10}
                      width={54}
                      height={22}
                      rx={6}
                      className="fill-neutral-900 dark:fill-white"
                    />
                  )}
                  <text
                    x={cx}
                    y={baseY + 25}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight={isHovered ? "800" : "600"}
                    className={cn(
                      isHovered
                        ? "fill-white dark:fill-neutral-900"
                        : "fill-neutral-500 dark:fill-neutral-400 hover:fill-neutral-900"
                    )}
                  >
                    {narrow ? `${item.month.slice(0, 3)}${item.month.slice(-2)}` : item.month}
                  </text>
                </g>

                {/* Electricity Dot & Label */}
                {(activeFilter === 'all' || activeFilter === 'dien') && (
                  <g>
                    {isHovered && (
                      <circle
                        cx={cx}
                        cy={dy}
                        r="11"
                        fill="#f59e0b"
                        opacity="0.25"
                      />
                    )}
                    <circle
                      cx={cx}
                      cy={dy}
                      r={isHovered ? "6.5" : "4.5"}
                      fill="#f59e0b"
                      stroke="#ffffff"
                      strokeWidth={isHovered ? "2.5" : "1.8"}
                      filter={isHovered ? "url(#pointGlow)" : undefined}
                      className="transition-all duration-200"
                    />
                    <text
                      x={cx}
                      y={dy - 10}
                      textAnchor="middle"
                      fontSize={isHovered ? "11.5" : "10"}
                      fontWeight="800"
                      fill="#d97706"
                      className="select-none font-num drop-shadow-[0_1px_2px_rgba(255,255,255,0.8)] dark:drop-shadow-none"
                    >
                      {fmt(item.dien)}
                    </text>
                  </g>
                )}

                {/* Water Dot & Label */}
                {(activeFilter === 'all' || activeFilter === 'nuoc') && (
                  <g>
                    {isHovered && (
                      <circle
                        cx={cx}
                        cy={wy}
                        r="11"
                        fill="#2563eb"
                        opacity="0.25"
                      />
                    )}
                    <circle
                      cx={cx}
                      cy={wy}
                      r={isHovered ? "6.5" : "4.5"}
                      fill="#2563eb"
                      stroke="#ffffff"
                      strokeWidth={isHovered ? "2.5" : "1.8"}
                      filter={isHovered ? "url(#pointGlow)" : undefined}
                      className="transition-all duration-200"
                    />
                    <text
                      x={cx}
                      y={wy + 18}
                      textAnchor="middle"
                      fontSize={isHovered ? "11.5" : "10"}
                      fontWeight="800"
                      fill="#2563eb"
                      className="select-none font-num drop-shadow-[0_1px_2px_rgba(255,255,255,0.8)] dark:drop-shadow-none"
                    >
                      {fmt(item.nuoc)} m³
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      </> : <div role="status" className="kit-data-surface rounded-2xl p-6 text-center"><p className="apple-headline kit-text-primary">Chưa có dữ liệu biểu đồ</p><p className="mt-1 apple-callout kit-text-secondary">Số liệu điện và nước sẽ hiển thị khi được cập nhật cho kỳ này.</p></div>}
    </div>
  );
}
