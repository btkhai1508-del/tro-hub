import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, dayLines, dayMarks, daySummary, manyHouses, placeBubble, vnClock, type ActivityDay } from '../activity.ts';

const day: ActivityDay = {
  invoices: [
    { houseId: 'LVC', houseName: 'Nhà trọ LVC', kind: 'all', count: 12, billingMonth: '2026-12' },
    { houseId: 'LVC', houseName: 'Nhà trọ LVC', kind: 'rooms', rooms: ['101', '102'], count: 2, billingMonth: '2026-11' },
  ],
  payments: [{ houseId: 'LVC', houseName: 'Nhà trọ LVC', room: '101', amount: 2_444_900, at: '2026-12-05T02:14:00Z', method: 'bank' }],
};

test('lịch hoạt động: dấu dưới ngày, tối đa 3, theo thứ tự thanh toán / tất cả / từng phòng', () => {
  assert.deepEqual(dayMarks(undefined), []);
  assert.deepEqual(dayMarks(day), ['payment', 'invoice-all', 'invoice-rooms']);
  assert.deepEqual(dayMarks({ invoices: [], payments: day.payments }), ['payment']);
});

test('lịch hoạt động: dòng trong bong bóng và tên đọc cho trình đọc màn hình', () => {
  const lines = dayLines(day, '2026-12-05', false);
  assert.equal(lines[0], 'Tạo hoá đơn tất cả phòng · Nhà trọ LVC (12)');
  assert.equal(lines[1], 'Tạo hoá đơn: 101, 102 · kỳ 11/2026');
  assert.match(lines[2], /^Thanh toán 101 · 2[.,]444[.,]900\u00a0đ · 09:14$/);
  assert.match(dayLines(day, '2026-12-05', true)[2], /^Thanh toán 101 · Nhà trọ LVC · /);
  assert.equal(daySummary(day), '1 thanh toán, tạo hoá đơn tất cả phòng, tạo hoá đơn 2 phòng');
  assert.equal(manyHouses({ a: day }), false);
  assert.equal(manyHouses({ a: day, b: { invoices: [], payments: [{ ...day.payments[0], houseId: 'TK' }] } }), true);
  assert.equal(vnClock('2026-12-05T23:30:00Z'), '06:30');
  assert.equal(dayKey(new Date(2026, 0, 3)), '2026-01-03');
});

test('lịch hoạt động: bong bóng nằm trong màn hình, đuôi chỉ vào ngày', () => {
  const vp = { width: 390, height: 800 };
  const b = { width: 260, height: 90 };
  const mid = placeBubble({ left: 180, top: 400, width: 40, height: 40 }, b, vp);
  assert.deepEqual(mid, { top: 300, left: 70, tail: 130, side: 'above' });
  const edge = placeBubble({ left: 350, top: 400, width: 40, height: 40 }, b, vp);
  assert.equal(edge.left, 122); // 390 - 260 - 8
  assert.equal(edge.tail, 246); // clamped clear of the corner (370 - 122 = 248 → 246)
  const top = placeBubble({ left: 0, top: 20, width: 40, height: 40 }, b, vp);
  assert.equal(top.side, 'below');
  assert.equal(top.left, 8);
  assert.equal(top.tail, 14);
});
