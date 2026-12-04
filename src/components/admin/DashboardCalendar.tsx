import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight } from '../AppIcons';
import { cn } from '../../lib/utils';
import { workerFetch } from '../../lib/api';
import { dayKey, dayLines, dayMarks, daySummary, manyHouses, placeBubble, type ActivityDays } from '../../lib/activity';

/**
 * Tổng quan: a month calendar (Monday first) that doubles as the activity history (worker mode): under each day
 * number, monochrome marks for the payments received and the invoices issued that day; hovering, tapping or
 * focusing a day opens a small bubble listing them. Arrows move the focused day, PageUp/PageDown the month.
 */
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

const monthParam = (d: Date) => `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

/** The activity of the month on screen; `refreshKey` changing (e.g. after a save) reloads it. Off: nothing is fetched. */
function useMonthActivity(view: Date, enabled: boolean, houseId: string | undefined, refreshKey: unknown) {
  const [days, setDays] = useState<ActivityDays>({});
  const [error, setError] = useState('');
  const month = monthParam(view);
  // Another month or house: start empty (no marks from the month before); a refresh keeps what is shown until it answers.
  useEffect(() => { setDays({}); setError(''); }, [month, enabled, houseId]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const q = `month=${encodeURIComponent(month)}${houseId ? `&houseId=${encodeURIComponent(houseId)}` : ''}`;
    workerFetch(`/api/admin/activity?${q}`)
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!live) return;
        if (res.ok && body?.success) { setDays(body.days ?? {}); setError(''); }
        else setError(body?.error || 'Không tải được lịch sử hoạt động.');
      })
      .catch(() => { if (live) setError('Không tải được lịch sử hoạt động.'); });
    return () => { live = false; };
  }, [month, enabled, houseId, refreshKey]);
  return { days, error };
}

interface Bubble { key: string; anchor: HTMLElement; id: string }

/** The chat-bubble popover, in a portal so a blurred card cannot clip or offset it; its tail points at the day. */
function ActivityBubble({ bubble, lines }: { bubble: Bubble; lines: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<ReturnType<typeof placeBubble> | null>(null);
  const place = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const r = bubble.anchor.getBoundingClientRect();
    setPos(placeBubble({ left: r.left, top: r.top, width: r.width, height: r.height }, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [bubble.anchor]);
  useLayoutEffect(place, [place, lines]);
  useEffect(() => {
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [place]);
  return createPortal(
    <div
      ref={ref}
      id={bubble.id}
      role="tooltip"
      data-testid="dash-activity-bubble"
      className={cn('dash-activity-bubble', pos?.side === 'below' && 'is-below')}
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, ['--tail-x' as string]: `${pos?.tail ?? 0}px`, visibility: pos ? 'visible' : 'hidden' }}
    >
      <ul>{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </div>,
    document.body,
  );
}

export function DashboardCalendar({ className, activity = false, houseId, refreshKey }: {
  className?: string;
  /** Worker staff: show the activity history (invoices issued, payments received). */
  activity?: boolean;
  /** One house only; omitted = every house the viewer may see. */
  houseId?: string;
  refreshKey?: unknown;
}) {
  const today = useMemo(() => new Date(), []);
  const [focused, setFocused] = useState(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()));
  const [view, setView] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const gridRef = useRef<HTMLTableElement>(null);
  const keyMoved = useRef(false);
  const titleId = React.useId();
  const bubbleId = React.useId();
  const { days, error } = useMonthActivity(view, activity, houseId, refreshKey);
  const withHouse = useMemo(() => manyHouses(days), [days]);
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const lastPointer = useRef<string>('');
  const pointerFocus = useRef(false);

  const openFor = (d: Date, el: HTMLElement) => {
    const key = dayKey(d);
    if (!days[key] || !inView(d)) return setBubble(null);
    setBubble({ key, anchor: el, id: bubbleId });
  };
  // A tap elsewhere or Escape closes it; a month change drops it.
  useEffect(() => {
    if (!bubble) return;
    const down = (e: PointerEvent) => { if (!bubble.anchor.contains(e.target as Node)) setBubble(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setBubble(null); };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', esc); };
  }, [bubble]);
  useEffect(() => { setBubble(null); }, [view]);
  useEffect(() => { setBubble((b) => (b && !days[b.key] ? null : b)); }, [days]);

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
                const key = dayKey(d);
                const info = inView(d) ? days[key] : undefined;
                const marks = dayMarks(info);
                const summary = daySummary(info);
                const open = bubble?.key === key && !!info;
                return (
                  <td key={d.getTime()} role="gridcell" className="p-0 text-center">
                    <span
                      tabIndex={isStop ? 0 : -1}
                      aria-label={summary ? `${dayLabel(d)}: ${summary}` : dayLabel(d)}
                      aria-current={isToday ? 'date' : undefined}
                      aria-describedby={open ? bubbleId : undefined}
                      data-day={key}
                      onPointerDown={(e) => { lastPointer.current = e.pointerType; pointerFocus.current = true; }}
                      onPointerEnter={(e) => { if (e.pointerType === 'mouse') openFor(d, e.currentTarget); }}
                      onPointerLeave={(e) => { if (e.pointerType === 'mouse' && bubble?.key === key) setBubble(null); }}
                      onClick={(e) => {
                        pointerFocus.current = false;
                        setFocused(d);
                        // Touch / pen: a tap toggles; a mouse click keeps what hovering opened.
                        if (lastPointer.current !== 'mouse' && open) setBubble(null);
                        else openFor(d, e.currentTarget);
                      }}
                      onFocus={(e) => {
                        if (!sameDay(d, focused)) setFocused(d);
                        if (!pointerFocus.current) openFor(d, e.currentTarget);
                        pointerFocus.current = false;
                      }}
                      onBlur={() => { if (bubble?.key === key && lastPointer.current !== 'touch') setBubble(null); }}
                      className={cn(
                        'dash-calendar-day font-num',
                        !inView(d) && 'is-outside',
                        isToday && 'is-today',
                        info && 'has-activity',
                      )}
                    >
                      <span className="dash-calendar-num">{d.getDate()}</span>
                      {marks.length > 0 && (
                        <span className="dash-calendar-marks" aria-hidden="true">
                          {marks.map(m => <i key={m} className={`dash-mark dash-mark-${m}`} />)}
                        </span>
                      )}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p role="status" className="mt-2 text-xs text-neutral-600 dark:text-neutral-300">{error}</p>}
      {bubble && days[bubble.key] && <ActivityBubble bubble={bubble} lines={dayLines(days[bubble.key], bubble.key, withHouse)} />}
    </div>
  );
}
