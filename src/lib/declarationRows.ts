/**
 * Rows of the "Kỳ kê khai" book. A row keeps its room code only to avoid adding the same room twice;
 * the printed book shows the payment date, the tenant's name and the amount, never the room.
 */
export interface DeclRow { room?: string; date?: string; person?: string; amount?: number }
export interface PaidRoom { room: string; name: string; paidAt?: string; amount?: number }

/** "Nguyễn A (LVC-101)" → "Nguyễn A". */
export const stripRoom = (person?: string): string => String(person ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim();

const dayOf = (paidAt?: string) => (paidAt || '').match(/\d{1,2}\/\d{1,2}\/\d{4}/)?.[0] ?? '';
const blank = (r: DeclRow) => !r.date && !r.person && !r.amount;

/**
 * Saved rows keep the admin's edits (name cleaned of its room). A room paid after the book was saved is added;
 * a saved row of a paid room with no date gets the payment date.
 */
export function mergePaidRooms(rows: DeclRow[], paid: PaidRoom[], minRows = 8): DeclRow[] {
  const out: DeclRow[] = rows.map((r) => {
    const match = r.room ? paid.find((p) => p.room === r.room) : undefined;
    return { ...r, person: stripRoom(r.person), date: r.date || dayOf(match?.paidAt) };
  });
  for (const p of paid) {
    if (out.some((r) => r.room === p.room)) continue;
    const row: DeclRow = { room: p.room, date: dayOf(p.paidAt), person: stripRoom(p.name), amount: p.amount || 0 };
    const empty = out.findIndex(blank);
    if (empty >= 0) out[empty] = row; else out.push(row);
  }
  while (out.length < minRows) out.push({ date: '', person: '', amount: 0 });
  return out;
}

/** What gets saved: the same rows, so two identical states compare equal. */
export const rowsSignature = (rows: DeclRow[], sigDate: string): string =>
  JSON.stringify([rows.map((r) => [r.room ?? '', r.date ?? '', r.person ?? '', Number(r.amount) || 0]), sigDate ?? '']);

/**
 * "Ngày ký": only the day is chosen; month and year are the declaration month's ('MM/YYYY'). Stored as
 * "Ngày D tháng M năm YYYY"; empty = not chosen (the PDF prints "Ngày ….. tháng M năm YYYY").
 */
export function daysInDeclarationMonth(month: string): number {
  const m = /^(\d{1,2})\/(\d{4})$/.exec(month.trim());
  return m ? new Date(Number(m[2]), Number(m[1]), 0).getDate() : 31;
}

/** The day of a stored signature date, or 0 when none is chosen (or it does not fit the month). */
export function sigDayOf(text: string, month: string): number {
  const m = /(\d{1,2})\D+\d{1,2}\D+\d{4}/.exec(text || '');
  const day = m ? Number(m[1]) : 0;
  return day >= 1 && day <= daysInDeclarationMonth(month) ? day : 0;
}

export function sigDateText(day: number, month: string): string {
  const m = /^(\d{1,2})\/(\d{4})$/.exec(month.trim());
  if (!m || !day || day < 1 || day > daysInDeclarationMonth(month)) return '';
  return `Ngày ${day} tháng ${Number(m[1])} năm ${m[2]}`;
}
