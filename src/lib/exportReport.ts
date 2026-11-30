/**
 * Report rows for the "Xuất file" utility (Excel / PDF), built from the rows of GET /api/admin/rooms.
 * Every figure is copied from the Worker row (nothing is recomputed), so the file matches the
 * Hoá đơn and Điện nước tabs of the same month. No ID number, phone or password is exported.
 */

export type ReportKind = 'text' | 'num' | 'money';
export interface ReportColumn { key: keyof ReportRow; label: string; kind: ReportKind; width: number }

export interface ReportRow {
  room: string; tenant: string;
  dienCu: number | null; dienMoi: number | null; dienUsed: number | null; tienDien: number | null;
  nuocCu: number | null; nuocMoi: number | null; nuocUsed: number | null; tienNuoc: number | null;
  tienPhong: number | null; tienRac: number | null; tienNet: number | null; tienXe: number | null; tienKhac: number | null;
  tong: number | null; status: string; paidAt: string;
}

/** Same order as the month tab of the old Google Sheet; the account tab is left out. */
export const REPORT_COLUMNS: ReportColumn[] = [
  { key: 'room', label: 'Phòng', kind: 'text', width: 8 },
  { key: 'tenant', label: 'Người thuê', kind: 'text', width: 22 },
  { key: 'dienCu', label: 'Điện cũ', kind: 'num', width: 9 },
  { key: 'dienMoi', label: 'Điện mới', kind: 'num', width: 9 },
  { key: 'dienUsed', label: 'Điện dùng', kind: 'num', width: 9 },
  { key: 'tienDien', label: 'Tiền điện', kind: 'money', width: 12 },
  { key: 'nuocCu', label: 'Nước cũ', kind: 'num', width: 9 },
  { key: 'nuocMoi', label: 'Nước mới', kind: 'num', width: 9 },
  { key: 'nuocUsed', label: 'Nước dùng', kind: 'num', width: 9 },
  { key: 'tienNuoc', label: 'Tiền nước', kind: 'money', width: 12 },
  { key: 'tienPhong', label: 'Tiền phòng', kind: 'money', width: 12 },
  { key: 'tienRac', label: 'Rác', kind: 'money', width: 10 },
  { key: 'tienNet', label: 'Internet', kind: 'money', width: 10 },
  { key: 'tienXe', label: 'Xe máy', kind: 'money', width: 10 },
  { key: 'tienKhac', label: 'Khác', kind: 'money', width: 10 },
  { key: 'tong', label: 'Tổng cộng', kind: 'money', width: 13 },
  { key: 'status', label: 'Trạng thái', kind: 'text', width: 16 },
  { key: 'paidAt', label: 'Ngày thanh toán', kind: 'text', width: 14 },
];

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function statusText(r: any): string {
  if (r.invoiceId === null || r.invoiceId === undefined) return 'Chưa lập hoá đơn';
  if (r.draft) return 'Hoá đơn nháp';
  if (r.paymentStatus === 'paid') return 'Đã thanh toán';
  if (r.paymentStatus === 'pending') return 'Chờ xác nhận';
  return 'Chưa thanh toán';
}

/** Natural order of room codes: "LVC-2" before "LVC-10". */
const byRoom = (a: ReportRow, b: ReportRow) => a.room.localeCompare(b.room, 'vi', { numeric: true });

/** One row per room that has a resident or an invoice; empty rooms with nothing to report are left out. */
export function buildReportRows(rooms: any[]): ReportRow[] {
  return (rooms || [])
    .filter((r) => (Array.isArray(r?.occupants) && r.occupants.length > 0) || (r?.invoiceId !== null && r?.invoiceId !== undefined))
    .map((r): ReportRow => {
      const has = r.invoiceId !== null && r.invoiceId !== undefined;
      const hasMeter = !r.missingMeters || num(r.dienMoi) || num(r.nuocMoi);
      return {
        room: String(r.roomName ?? r.room ?? ''),
        tenant: (r.occupants ?? []).map((o: any) => o?.name).filter(Boolean).join(', '),
        dienCu: hasMeter ? num(r.dienCu) : null, dienMoi: hasMeter ? num(r.dienMoi) : null, dienUsed: hasMeter ? num(r.dienUsed) : null,
        tienDien: has ? num(r.tienDien) : null,
        nuocCu: hasMeter ? num(r.nuocCu) : null, nuocMoi: hasMeter ? num(r.nuocMoi) : null, nuocUsed: hasMeter ? num(r.nuocUsed) : null,
        tienNuoc: has ? num(r.tienNuoc) : null,
        tienPhong: has ? num(r.tienPhong) : null, tienRac: has ? num(r.tienRac) : null, tienNet: has ? num(r.tienNet) : null,
        tienXe: has ? num(r.tienXe) : null, tienKhac: has ? num(r.tienKhac) : null,
        tong: has ? num(r.tongTien) : null,
        status: statusText(r),
        paidAt: has && r.paymentStatus === 'paid' ? String(r.paidAt ?? '') : '',
      };
    })
    .sort(byRoom);
}

/** Sum row for the money and usage columns (empty cells count as 0). */
export function reportTotals(rows: ReportRow[]): Partial<Record<keyof ReportRow, number>> {
  const out: Partial<Record<keyof ReportRow, number>> = {};
  for (const c of REPORT_COLUMNS) {
    if (c.kind === 'text' || c.key === 'dienCu' || c.key === 'dienMoi' || c.key === 'nuocCu' || c.key === 'nuocMoi') continue;
    out[c.key] = rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0);
  }
  return out;
}

const key = (m: string) => Number(m.slice(3, 7)) * 12 + Number(m.slice(0, 2));
const fromKey = (k: number) => `${String(((k - 1) % 12) + 1).padStart(2, '0')}/${Math.floor((k - 1) / 12)}`;

/** Every 'MM/YYYY' from `from` to `to` inclusive (swapped when reversed), at most 24. */
export function monthsBetween(from: string, to: string): string[] {
  if (!/^\d{2}\/\d{4}$/.test(from) || !/^\d{2}\/\d{4}$/.test(to)) return [];
  const [a, b] = key(from) <= key(to) ? [key(from), key(to)] : [key(to), key(from)];
  const out: string[] = [];
  for (let k = a; k <= b && out.length < 24; k++) out.push(fromKey(k));
  return out;
}

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');

/** tro-hub-<căn>-<MM-YYYY>[_<MM-YYYY>].<ext>; the house name is reduced to ASCII letters and digits. */
export function reportFileName(houseName: string, months: string[], ext: 'xlsx' | 'pdf'): string {
  const slug = plain(houseName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'can-tro';
  const dash = (m: string) => m.replace('/', '-');
  const span = months.length > 1 ? `${dash(months[0])}_${dash(months[months.length - 1])}` : dash(months[0] ?? '');
  return `tro-hub-${slug}-${span}.${ext}`;
}

/** An Excel sheet name: at most 31 characters, none of []:*?/\, unique inside the file. */
export function sheetName(base: string, used: Set<string>): string {
  const clean = base.replace(/[\[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
  let name = clean;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${clean.slice(0, 31 - String(i).length - 1)} ${i}`;
  used.add(name.toLowerCase());
  return name;
}
