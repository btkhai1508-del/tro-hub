/**
 * What a resident owes, counted the same way on every screen (Trang chủ, Hoá đơn, Thanh toán).
 */
interface OwedInvoice { month: string; status: string; total: number; amountDue?: number }

const invoiceMonthKey = (month: string) => {
  const [m = '', y = ''] = String(month || '').split('/');
  return `${y}${m.padStart(2, '0')}`;
};

/** The resident's unpaid invoices, newest month first. */
export const unpaidInvoicesOf = <T extends Pick<OwedInvoice, 'month' | 'status'>>(invoices: T[]): T[] =>
  invoices.filter((i) => i.status === 'unpaid').sort((a, b) => invoiceMonthKey(b.month).localeCompare(invoiceMonthKey(a.month)));

/**
 * Everything the resident still owes, every unpaid invoice included. Worker mode: the newest unpaid invoice's
 * amountDue already holds all earlier months' debt plus its own remainder (partial payments taken off), so
 * that one figure is the total. Sheet mode (no amountDue): the sum of the unpaid invoices' totals.
 */
export const totalOwedOf = (invoices: OwedInvoice[]): number => {
  const unpaid = unpaidInvoicesOf(invoices);
  if (!unpaid.length) return 0;
  return unpaid[0].amountDue ?? unpaid.reduce((sum, i) => sum + (Number(i.total) || 0), 0);
};
