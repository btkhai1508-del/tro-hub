/**
 * Tổng quan calendar = activity history (worker mode). The Worker answers GET /api/admin/activity?month=MM/YYYY with,
 * per Vietnam calendar day, the invoices issued and the payments received; this file turns one day into the marks
 * under the day number, the popover lines and the day's accessible name, and places the popover inside the viewport.
 */
import { formatVnd } from './adminAlerts.ts';

export interface ActivityInvoices { houseId: string; houseName: string; kind: 'all' | 'rooms'; rooms?: string[]; count: number; billingMonth: string }
export interface ActivityPayment { houseId: string; houseName: string; room: string; amount: number; at: string; method?: 'bank' | 'cash' }
export interface ActivityDay { invoices: ActivityInvoices[]; payments: ActivityPayment[] }
export type ActivityDays = Record<string, ActivityDay>;

/** Marks under a day number, at most 3, all in the text colour: filled dot = payment, ring = invoices for some rooms, hollow square = invoices for every room. */
export type ActivityMark = 'payment' | 'invoice-rooms' | 'invoice-all';

export function dayMarks(day: ActivityDay | undefined): ActivityMark[] {
  if (!day) return [];
  const marks: ActivityMark[] = [];
  if (day.payments.length) marks.push('payment');
  if (day.invoices.some((i) => i.kind === 'all')) marks.push('invoice-all');
  if (day.invoices.some((i) => i.kind === 'rooms')) marks.push('invoice-rooms');
  return marks;
}

/** 'YYYY-MM-DD' of a local calendar date (the calendar's cells). */
export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Vietnam wall clock 'HH:MM' of an ISO instant. */
export function vnClock(iso: string): string {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? new Date(at + 7 * 3600_000).toISOString().slice(11, 16) : '';
}

/** True when the month's data spans more than one house: then each line names its house. */
export function manyHouses(days: ActivityDays): boolean {
  const ids = new Set<string>();
  for (const d of Object.values(days)) {
    d.invoices.forEach((i) => ids.add(i.houseId));
    d.payments.forEach((p) => ids.add(p.houseId));
  }
  return ids.size > 1;
}

const billingNote = (i: ActivityInvoices, day: string) => {
  const [y, m] = i.billingMonth.split('-');
  return i.billingMonth === day.slice(0, 7) || !y || !m ? '' : ` · kỳ ${m}/${y}`;
};

/** The popover lines of a day: invoices first, then payments in time order. */
export function dayLines(day: ActivityDay | undefined, dayIso: string, withHouse: boolean): string[] {
  if (!day) return [];
  const lines: string[] = [];
  for (const i of day.invoices) {
    if (i.kind === 'all') lines.push(`Tạo hoá đơn tất cả phòng · ${i.houseName} (${i.count})${billingNote(i, dayIso)}`);
    else lines.push(`Tạo hoá đơn: ${(i.rooms ?? []).join(', ')}${withHouse ? ` · ${i.houseName}` : ''}${billingNote(i, dayIso)}`);
  }
  for (const p of day.payments) {
    const what = p.method === 'cash' ? 'Tiền mặt' : 'Thanh toán';
    // The amount keeps its "đ" on the same line (no-break space).
    lines.push(`${what} ${p.room || '—'}${withHouse ? ` · ${p.houseName}` : ''} · ${formatVnd(p.amount).replace(' ', '\u00a0')} · ${vnClock(p.at)}`);
  }
  return lines;
}

/** Spoken summary appended to the day's label, e.g. "2 thanh toán, tạo hoá đơn tất cả phòng". */
export function daySummary(day: ActivityDay | undefined): string {
  if (!day) return '';
  const parts: string[] = [];
  if (day.payments.length) parts.push(`${day.payments.length} thanh toán`);
  if (day.invoices.some((i) => i.kind === 'all')) parts.push('tạo hoá đơn tất cả phòng');
  const rooms = day.invoices.filter((i) => i.kind === 'rooms').reduce((n, i) => n + i.count, 0);
  if (rooms) parts.push(`tạo hoá đơn ${rooms} phòng`);
  return parts.join(', ');
}

export interface Rect { left: number; top: number; width: number; height: number }

/**
 * Where the bubble goes: above the day when it fits, else below; horizontally centred on the day and kept `margin`
 * inside the viewport; the tail's x is relative to the bubble and stays clear of its rounded corners.
 */
export function placeBubble(anchor: Rect, bubble: { width: number; height: number }, viewport: { width: number; height: number }, gap = 10, margin = 8) {
  const cx = anchor.left + anchor.width / 2;
  const above = anchor.top - gap - bubble.height >= margin;
  const top = above ? anchor.top - gap - bubble.height : Math.min(anchor.top + anchor.height + gap, Math.max(margin, viewport.height - bubble.height - margin));
  const left = Math.min(Math.max(cx - bubble.width / 2, margin), Math.max(margin, viewport.width - bubble.width - margin));
  const tail = Math.min(Math.max(cx - left, 14), bubble.width - 14);
  return { top, left, tail, side: above ? ('above' as const) : ('below' as const) };
}
