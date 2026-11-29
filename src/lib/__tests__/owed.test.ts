import { test } from 'node:test';
import assert from 'node:assert/strict';
import { totalOwedOf, unpaidInvoicesOf } from '../owed.ts';

const inv = (month: string, status: string, total: number, amountDue?: number) => ({ month, status, total, ...(amountDue !== undefined && { amountDue }) });

test('nothing unpaid: owes 0', () => {
  assert.equal(totalOwedOf([inv('11/2026', 'paid', 100)]), 0);
});

test('Sheet mode: sums every unpaid invoice, not only this month', () => {
  assert.equal(totalOwedOf([inv('12/2026', 'unpaid', 300), inv('11/2026', 'unpaid', 200), inv('10/2026', 'paid', 999)]), 500);
});

test('Worker mode: the newest unpaid invoice amountDue is the total (partial payments already off)', () => {
  // 11/2026 owes 150 of 200 after a partial payment; 12/2026 owes 300 → amountDue 450 on December.
  assert.equal(totalOwedOf([inv('11/2026', 'unpaid', 200, 150), inv('12/2026', 'unpaid', 300, 450)]), 450);
});

test('newest is by month, across years, whatever the list order', () => {
  const list = [inv('12/2025', 'unpaid', 1), inv('1/2026', 'unpaid', 2), inv('11/2025', 'unpaid', 3)];
  assert.deepEqual(unpaidInvoicesOf(list).map((i) => i.month), ['1/2026', '12/2025', '11/2025']);
});

test('pending and paid invoices are not counted as unpaid', () => {
  assert.equal(totalOwedOf([inv('12/2026', 'pending', 300), inv('11/2026', 'unpaid', 200)]), 200);
});
