import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaPath, smoothPath, trendDomain, trendPoints, trendX } from '../trendChart.ts';

test('biểu đồ: thang đo có khoảng đệm, toàn số 0 và một giá trị không ra NaN', () => {
  assert.deepEqual(trendDomain([]), [0, 1]);
  assert.deepEqual(trendDomain([0, 0, 0]), [0, 1]);
  assert.deepEqual(trendDomain([100, 200]), [85, 215]);
  const [lo, hi] = trendDomain([50]);
  assert.ok(lo < 50 && hi > 50);
  assert.deepEqual(trendDomain([0, 10]), [0, 11.5]);
});

test('biểu đồ: vị trí điểm, số 0 nằm ở đáy, một tháng nằm giữa', () => {
  assert.equal(trendX(0, 1, 0, 100), 50);
  assert.equal(trendX(5, 6, 0, 100), 100);
  const zero = trendPoints([0, 0], 0, 100, 10, 110);
  assert.deepEqual(zero, [{ x: 0, y: 110 }, { x: 100, y: 110 }]);
  const pts = trendPoints([1, Number.NaN, 3], 0, 100, 0, 100);
  assert.ok(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.ok(pts[2].y < pts[0].y);
});

test('biểu đồ: đường cong và vùng tô', () => {
  assert.equal(smoothPath([]), '');
  assert.equal(smoothPath([{ x: 5, y: 6 }]), 'M5.0 6.0');
  assert.equal(areaPath([{ x: 5, y: 6 }], 10), '');
  const d = smoothPath([{ x: 0, y: 0 }, { x: 60, y: 60 }]);
  assert.equal(d, 'M0.0 0.0 C10.0 10.0 50.0 50.0 60.0 60.0');
  const a = areaPath([{ x: 0, y: 0 }, { x: 60, y: 60 }], 100);
  assert.ok(a.endsWith('L60.0 100.0 L0.0 100.0 Z'));
  assert.ok(!/NaN/.test(a));
});
