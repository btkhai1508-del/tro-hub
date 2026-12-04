/**
 * The dashboard calendar's activity history: per Vietnam calendar day (UTC+7) of a month, the invoices issued that
 * day (grouped by house and issue batch: 'all' when the batch issued every invoice of that house for its billing
 * month, else 'rooms' with the room names) and the payments received (bank transfers at the time SePay received the
 * money, cash markings at the time they were marked). Staff only: without houseId every house the caller may see,
 * with houseId only that house (403 if it is not theirs). Reads each landlord's store through the routing layer.
 */
import type { Hono } from 'hono';
import { fail, staffOnly, type App } from '../app.ts';
import { storesOf } from './alerts.ts';
import { requireAuth } from './auth.ts';
import { parseMonth, staffHouseIds } from './rent.ts';

const VN_OFFSET = 7 * 3600_000;
/** Issued_at values this close (seconds) in the same house and billing month belong to one issue request. */
const BATCH_GAP_S = 3;

export interface ActivityInvoices { houseId: string; houseName: string; kind: 'all' | 'rooms'; rooms?: string[]; count: number; billingMonth: string }
export interface ActivityPayment { houseId: string; houseName: string; room: string; amount: number; at: string; method: 'bank' | 'cash' }
export interface ActivityDay { invoices: ActivityInvoices[]; payments: ActivityPayment[] }

const sqlUtc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const parseUtc = (t: string) => Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(t) ? `${t.replace(' ', 'T')}Z` : t);
const vnDay = (ms: number) => new Date(ms + VN_OFFSET).toISOString().slice(0, 10);
const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

/** [start, end) of a Vietnam calendar month 'YYYY-MM' as UTC SQL times. */
function monthRange(month: string): [string, string] {
  const [y, m] = month.split('-').map(Number);
  return [sqlUtc(Date.UTC(y, m - 1, 1) - VN_OFFSET), sqlUtc(Date.UTC(y, m, 1) - VN_OFFSET)];
}

export function registerActivity(app: Hono<App>): void {
  app.use('/api/admin/activity', requireAuth, staffOnly);

  app.get('/api/admin/activity', async (c) => {
    const month = parseMonth(c.req.query('month'));
    if (!month) return fail(c, 400, 'MONTH_INVALID', 'Tháng không hợp lệ (dùng 12/2026 hoặc 2026-12).');
    const mine = staffHouseIds(c.get('viewer'));
    const given = (c.req.query('houseId') ?? '').trim();
    if (given && !mine.includes(given)) return fail(c, 403, 'HOUSE_FORBIDDEN', 'Bạn không có quyền xem nhà trọ này.');
    const [start, end] = monthRange(month);
    const days: Record<string, ActivityDay> = {};
    const day = (key: string) => (days[key] ??= { invoices: [], payments: [] });

    for (const s of await storesOf(c, given ? [given] : mine)) {
      const hs = s.houseIds;
      const name = (h: string) => s.names.get(h) ?? h;
      const [issued, totals, bank, cash] = await Promise.all([
        s.db.prepare(
          `SELECT i.house_id, i.month, datetime(i.issued_at) AS at, rm.name AS room
             FROM invoices i JOIN rooms rm ON rm.id = i.room_id
            WHERE i.house_id IN (${marks(hs.length)}) AND i.issued_at IS NOT NULL AND datetime(i.issued_at) >= ? AND datetime(i.issued_at) < ?
            ORDER BY i.house_id, i.month, at, rm.name`
        ).bind(...hs, start, end).all<{ house_id: string; month: string; at: string; room: string }>(),
        s.db.prepare(
          `SELECT house_id, month, COUNT(*) AS n FROM invoices WHERE house_id IN (${marks(hs.length)}) GROUP BY house_id, month`
        ).bind(...hs).all<{ house_id: string; month: string; n: number }>(),
        // One SePay transfer split over several invoices is several rows ('sepay-<id>', 'sepay-<id>#<invoice>'): one payment.
        s.db.prepare(
          `SELECT p.house_id, p.amount, datetime(p.paid_at) AS at, CASE WHEN instr(p.reference, '#') > 0 THEN substr(p.reference, 1, instr(p.reference, '#') - 1) ELSE COALESCE(p.reference, 'id:' || p.id) END AS ref,
                  rm.name AS room, (instr(COALESCE(p.reference, ''), '#') = 0) AS head
             FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN rooms rm ON rm.id = i.room_id
            WHERE p.house_id IN (${marks(hs.length)}) AND p.method = 'bank' AND datetime(p.paid_at) >= ? AND datetime(p.paid_at) < ?
            ORDER BY at, p.id`
        ).bind(...hs, start, end).all<{ house_id: string; amount: number; at: string; ref: string; room: string | null; head: number | null }>(),
        s.db.prepare(
          `SELECT i.house_id, i.total AS amount, datetime(i.paid_at) AS at, rm.name AS room
             FROM invoices i JOIN rooms rm ON rm.id = i.room_id
            WHERE i.house_id IN (${marks(hs.length)}) AND i.status = 'cash' AND i.paid_at IS NOT NULL AND datetime(i.paid_at) >= ? AND datetime(i.paid_at) < ?`
        ).bind(...hs, start, end).all<{ house_id: string; amount: number; at: string; room: string }>(),
      ]);

      const total = new Map(totals.results.map((t) => [`${t.house_id}|${t.month}`, t.n]));
      // Issue batches: same house and billing month, issued_at within BATCH_GAP_S of the previous invoice.
      let batch: { house: string; month: string; last: number; first: number; rooms: string[] } | null = null;
      const flush = () => {
        if (!batch) return;
        const all = batch.rooms.length >= (total.get(`${batch.house}|${batch.month}`) ?? Infinity);
        day(vnDay(batch.first)).invoices.push({
          houseId: batch.house, houseName: name(batch.house), kind: all ? 'all' : 'rooms', ...(all ? {} : { rooms: batch.rooms }),
          count: batch.rooms.length, billingMonth: batch.month,
        });
        batch = null;
      };
      for (const r of issued.results) {
        const t = parseUtc(r.at);
        if (!batch || batch.house !== r.house_id || batch.month !== r.month || t - batch.last > BATCH_GAP_S * 1000) {
          flush();
          batch = { house: r.house_id, month: r.month, first: t, last: t, rooms: [] };
        }
        batch.rooms.push(r.room);
        batch.last = t;
      }
      flush();

      const transfers = new Map<string, ActivityPayment>();
      for (const p of bank.results) {
        const key = `${p.house_id}|${p.ref}`;
        const cur = transfers.get(key);
        if (cur) {
          cur.amount += p.amount;
          if (p.head && p.room) cur.room = p.room; // the first part names the room the resident paid for
          continue;
        }
        transfers.set(key, { houseId: p.house_id, houseName: name(p.house_id), room: p.room ?? '', amount: p.amount, at: `${p.at.replace(' ', 'T')}Z`, method: 'bank' });
      }
      const payments = [
        ...transfers.values(),
        ...cash.results.map((p): ActivityPayment => ({ houseId: p.house_id, houseName: name(p.house_id), room: p.room, amount: p.amount, at: `${p.at.replace(' ', 'T')}Z`, method: 'cash' })),
      ];
      for (const p of payments) day(vnDay(Date.parse(p.at))).payments.push(p);
    }
    for (const d of Object.values(days)) d.payments.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    return c.json({ success: true, month: `${month.slice(5, 7)}/${month.slice(0, 4)}`, days });
  });
}
