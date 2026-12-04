import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daysInDeclarationMonth, mergePaidRooms, sigDateText, sigDayOf, stripRoom, rowsSignature } from '../declarationRows.ts';

test('room is cut from the tenant name', () => {
  assert.equal(stripRoom('Nguyễn Văn A (LVC-101)'), 'Nguyễn Văn A');
  assert.equal(stripRoom('Trần B'), 'Trần B');
});

test('paid room is added with date, name and amount; none shows the room', () => {
  const rows = mergePaidRooms([], [{ room: 'LVC-101', name: 'An', paidAt: '05/11/2026 09:30', amount: 3000000 }]);
  assert.deepEqual(rows[0], { room: 'LVC-101', date: '05/11/2026', person: 'An', amount: 3000000 });
  assert.equal(rows.length, 8);
});

test('saved edits win, a missing date is filled, a room is never added twice', () => {
  const saved = [{ room: 'LVC-101', date: '', person: 'An (LVC-101)', amount: 2500000 }];
  const rows = mergePaidRooms(saved, [{ room: 'LVC-101', name: 'Khác', paidAt: '07/11/2026', amount: 3000000 }]);
  assert.equal(rows.filter((r) => r.room === 'LVC-101').length, 1);
  assert.equal(rows[0].amount, 2500000);
  assert.equal(rows[0].date, '07/11/2026');
  assert.equal(rows[0].person, 'An');
});

test('signature is equal for equal content and differs when an amount changes', () => {
  const a = mergePaidRooms([], []);
  assert.equal(rowsSignature(a, ''), rowsSignature(a.map((r) => ({ ...r })), ''));
  const b = a.map((r, i) => (i === 0 ? { ...r, amount: 5 } : r));
  assert.notEqual(rowsSignature(a, ''), rowsSignature(b, ''));
});

test('ngày ký: chỉ chọn ngày, tháng và năm theo kỳ kê khai', () => {
  assert.equal(daysInDeclarationMonth('02/2028'), 29);
  assert.equal(daysInDeclarationMonth('11/2026'), 30);
  assert.equal(sigDateText(5, '12/2026'), 'Ngày 5 tháng 12 năm 2026');
  assert.equal(sigDateText(0, '12/2026'), '');
  assert.equal(sigDateText(31, '11/2026'), '');
  assert.equal(sigDayOf('Ngày 5 tháng 12 năm 2026', '12/2026'), 5);
  assert.equal(sigDayOf('', '12/2026'), 0);
  assert.equal(sigDayOf('Ngày 31 tháng 12 năm 2026', '11/2026'), 0);
});
