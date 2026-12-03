import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from '../AppIcons';
import { cn } from '../../lib/utils';

/** Tổng quan: a plain month calendar (Monday first). No data; arrows move the focused day, PageUp/PageDown the month. */
const WEEKDAYS: [string, string][] = [
  ['T2', 'Thứ Hai'], ['T3', 'Thứ Ba'], ['T4', 'Thứ Tư'], ['T5', 'Thứ Năm'], ['T6', 'Thứ Sáu'], ['T7', 'Thứ Bảy'], ['CN', 'Chủ Nhật'],
];

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Same day number in another month, clamped to that month's length. */
const addMonths = (d: Date, n: number) => {
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last));
};
const dayLabel = (d: Date) => `${WEEKDAYS[(d.getDay() + 6) % 7][1]}, ${d.getDate()} tháng ${d.getMonth() + 1}, ${d.getFullYear()}`;

export function DashboardCalendar({ className }: { className?: string }) {
  const today = useMemo(() => new Date(), []);
  const [focused, setFocused] = useState(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()));
  const [view, setView] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const gridRef = useRef<HTMLTableElement>(null);
  const keyMoved = useRef(false);
  const titleId = React.useId();

  // Six weeks starting on the Monday on or before the 1st, so the card keeps one height.
  const weeks = useMemo(() => {
    const start = addDays(view, -((view.getDay() + 6) % 7));
    return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => addDays(start, w * 7 + i)));
  }, [view]);

  const inView = (d: Date) => d.getMonth() === view.getMonth() && d.getFullYear() === view.getFullYear();
  // The roving tab stop: the focused day when it is in this month, else the 1st.
  const tabStop = inView(focused) ? focused : view;

  useEffect(() => {
    if (!keyMoved.current) return;
    keyMoved.current = false;
    gridRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [focused, view]);

  const goMonth = (n: number) => {
    const next = new Date(view.getFullYear(), view.getMonth() + n, 1);
    setView(next);
    setFocused(addMonths(tabStop, n));
  };

  const moveTo = (d: Date) => {
    keyMoved.current = true;
    setFocused(d);
    if (!inView(d)) setView(new Date(d.getFullYear(), d.getMonth(), 1));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const base = tabStop;
    const weekday = (base.getDay() + 6) % 7;
    const moves: Record<string, () => Date> = {
      ArrowLeft: () => addDays(base, -1),
      ArrowRight: () => addDays(base, 1),
      ArrowUp: () => addDays(base, -7),
      ArrowDown: () => addDays(base, 7),
      Home: () => addDays(base, -weekday),
      End: () => addDays(base, 6 - weekday),
      PageUp: () => addMonths(base, -1),
      PageDown: () => addMonths(base, 1),
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    moveTo(move());
  };

  return (
    <div data-testid="dash-calendar" className={cn('dash-calendar soft-card p-4 sm:p-5', className)}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <button type="button" onClick={() => goMonth(-1)} aria-label="Tháng trước" className="dash-calendar-nav">
          <ChevronLeft size={22} />
        </button>
        <h3 id={titleId} aria-live="polite" className="type-h4 font-bold text-neutral-900 dark:text-white whitespace-nowrap">
          Tháng {view.getMonth() + 1}, {view.getFullYear()}
        </h3>
        <button type="button" onClick={() => goMonth(1)} aria-label="Tháng sau" className="dash-calendar-nav">
          <ChevronRight size={22} />
        </button>
      </div>
      <table ref={gridRef} role="grid" aria-labelledby={titleId} className="dash-calendar-grid w-full" onKeyDown={onKeyDown}>
        <thead>
          <tr>
            {WEEKDAYS.map(([short, full]) => (
              <th key={short} scope="col" abbr={full} className="text-[11px] font-semibold uppercase text-neutral-500 dark:text-neutral-400 pb-1">
                <span aria-hidden="true">{short}</span><span className="sr-only">{full}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, w) => (
            <tr key={w}>
              {week.map(d => {
                const isToday = sameDay(d, today);
                const isStop = sameDay(d, tabStop);
                return (
                  <td key={d.getTime()} role="gridcell" className="p-0 text-center">
                    <span
                      tabIndex={isStop ? 0 : -1}
                      aria-label={dayLabel(d)}
                      aria-current={isToday ? 'date' : undefined}
                      onClick={() => setFocused(d)}
                      onFocus={() => { if (!sameDay(d, focused)) setFocused(d); }}
                      className={cn(
                        'dash-calendar-day font-num',
                        !inView(d) && 'is-outside',
                        isToday && 'is-today',
                      )}
                    >
                      {d.getDate()}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
