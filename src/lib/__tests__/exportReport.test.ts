import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReportRows, reportTotals, monthsBetween, reportFileName, sheetName, REPORT_COLUMNS } from '../exportReport.ts';

const paid = { roomName: '101', invoiceId: 5, paymentStatus: 'paid', paidAt: '05/11/2026', draft: false, occupants: [{ name: 'An', phone: '09', cccdLast4: '1234' }, { name: 'Bình' }],
  dienCu: 100, dienMoi: 150, dienUsed: 50, nuocCu: 10, nuocMoi: 14, nuocUsed: 4, tienPhong: 3000000, tienDien: 175000, tienNuoc: 80000, tienRac: 30000, tienNet: 0, tienXe: 40000, tienKhac: 0, tongTien: 3325000, missingMeters: false };
const unpaid = { ...paid, roomName: '20', invoiceId: 6, paymentStatus: 'unpaid', paidAt: '', tongTien: 3300000 };
const noInvoice = { roomName: '3', invoiceId: null, occupants: [{ name: 'Chi' }], dienCu: 7, dienMoi: 0, dienUsed: 0, nuocCu: 1, nuocMoi: 0, nuocUsed: 0, missingMeters: true, paymentStatus: 'unpaid', tongTien: null };
const vacant = { roomName: '9', invoiceId: null, occupants: [] };

test('rows copy the Worker figures, sorted naturally, vacant rooms dropped', () => {
  const rows = buildReportRows([unpaid, vacant, paid, noInvoice]);
  assert.deepEqual(rows.map((r) => r.room), ['3', '20', '101']);
  const r = rows[2];
  assert.equal(r.tong, 3325000);
  assert.equal(r.dienUsed, 50);
  assert.equal(r.tenant, 'An\nBình');
  assert.equal(r.status, 'Đã thanh toán');
  assert.equal(r.paidAt, '05/11/2026');
});

test('room without invoice has empty money cells and no meter figures while unread', () => {
  const [r] = buildReportRows([noInvoice]);
  assert.equal(r.tong, null);
  assert.equal(r.tienDien, null);
  assert.equal(r.dienMoi, null);
  assert.equal(r.status, 'Chưa lập hoá đơn');
});

test('unpaid keeps no payment date; draft and pending statuses', () => {
  assert.equal(buildReportRows([unpaid])[0].paidAt, '');
  assert.equal(buildReportRows([{ ...paid, draft: true }])[0].status, 'Hoá đơn nháp');
  assert.equal(buildReportRows([{ ...paid, paymentStatus: 'pending' }])[0].status, 'Chờ xác nhận');
});

test('no sensitive field is exported', () => {
  const text = JSON.stringify(buildReportRows([paid]));
  assert.ok(!/1234|"09"|cccd|password/i.test(text));
  assert.ok(!REPORT_COLUMNS.some((c) => /cccd|mật khẩu|phone|sdt/i.test(c.label)));
});

test('totals add the invoice amounts, equal to the sum of Tổng cộng shown', () => {
  const rows = buildReportRows([paid, unpaid, noInvoice]);
  const t = reportTotals(rows);
  assert.equal(t.tong, 3325000 + 3300000);
  assert.equal(t.dienUsed, 100);
});

test('monthsBetween crosses a year and swaps a reversed range', () => {
  assert.deepEqual(monthsBetween('11/2026', '02/2027'), ['11/2026', '12/2026', '01/2027', '02/2027']);
  assert.deepEqual(monthsBetween('02/2027', '12/2026'), ['12/2026', '01/2027', '02/2027']);
  assert.deepEqual(monthsBetween('x', '12/2026'), []);
});

test('file and sheet names', () => {
  assert.equal(reportFileName('Nhà trọ Phong Lan 109/6', ['11/2026'], 'xlsx'), 'tro-hub-nha-tro-phong-lan-109-6-11-2026.xlsx');
  assert.equal(reportFileName('Đồng Xuân', ['11/2026', '12/2026'], 'pdf'), 'tro-hub-dong-xuan-11-2026_12-2026.pdf');
  const used = new Set<string>();
  assert.equal(sheetName('A/B:C', used), 'A B C');
  assert.equal(sheetName('A/B:C', used), 'A B C 2');
  assert.ok(sheetName('x'.repeat(50), used).length <= 31);
});

import { sheetCells } from '../exportXlsx.ts';
import { buildReportRows as build } from '../exportReport.ts';

test('xlsx file reads back with the same figures as the report rows', async () => {
  const { default: writeExcelFile } = await import('write-excel-file/universal');
  const { default: readExcel } = await import('read-excel-file/universal');
  const rows = build([paid, unpaid]);
  const blob = await writeExcelFile([{ data: sheetCells({ sheet: 'Nhà A', title: 'Nhà A - 11/2026', rows }), sheet: 'Nhà A' }] as any).toBlob();
  const sheets: any = await readExcel(blob as any);
  const data: any[][] = (Array.isArray(sheets) ? sheets[0].data : sheets) as any;
  assert.equal(data[0][0], 'Nhà A - 11/2026');
  assert.equal(data[1][0], 'Phòng');
  assert.equal(data[1][15], 'Tổng cộng');
  assert.equal(data[2][0], '20');
  assert.equal(data[2][15], 3300000);
  assert.equal(data[3][15], 3325000);
  assert.equal(data[4][15], 3300000 + 3325000);
  assert.equal(data[3][17], '05/11/2026');
});

test('several houses share one sheet: heading and total per house, then the grand total', () => {
  const a = build([{ room: '101', occupants: [{ name: 'A' }], invoiceId: 1, tongTien: 1000000 }]);
  const b = build([{ room: '201', occupants: [{ name: 'B' }], invoiceId: 2, tongTien: 2500000 }]);
  const cells = sheetCells({ sheet: 'Tháng 12-2026', title: 'Tất cả căn - Tháng 12/2026', rows: [...a, ...b], groups: [{ name: 'Nhà A', rows: a }, { name: 'Nhà B', rows: b }] });
  const first = cells.map((r) => r[0]?.value ?? null);
  assert.deepEqual(first, ['Tất cả căn - Tháng 12/2026', 'Phòng', 'Nhà A', '101', 'Tổng Nhà A', 'Nhà B', '201', 'Tổng Nhà B', 'Tổng cộng']);
  const tong = REPORT_COLUMNS.findIndex((c) => c.key === 'tong');
  assert.equal(cells[4][tong].value, 1000000);
  assert.equal(cells[7][tong].value, 2500000);
  assert.equal(cells[8][tong].value, 3500000);
});
