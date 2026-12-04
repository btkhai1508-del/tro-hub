import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaPath, cubicBezier, easeOutCubic, lerpSeries, phaseProgress, ratiosToPoints, smoothPath, springEase, trendDomain, trendPoints, trendRatios, trendX } from '../trendChart.ts';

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

test('biểu đồ (hiệu ứng): tiến độ pha, easing lò xo có vượt nhẹ và dừng đúng 1', () => {
  assert.equal(phaseProgress(-10, 0, 100), 0);
  assert.equal(phaseProgress(50, 0, 100), 0.5);
  assert.equal(phaseProgress(500, 100, 200), 1);
  assert.equal(phaseProgress(Infinity, 0, 100), 1);
  assert.equal(phaseProgress(5, 0, 0), 1);
  assert.equal(springEase(0), 0);
  assert.equal(springEase(1), 1);
  assert.equal(springEase(-1), 0);
  assert.equal(springEase(2), 1);
  let peak = 0;
  for (let t = 0; t <= 1; t += 0.01) { const v = springEase(t); assert.ok(Number.isFinite(v)); peak = Math.max(peak, v); }
  assert.ok(peak > 1.05 && peak < 1.2, `overshoot ${peak}`);
  const linear = cubicBezier(0, 0, 1, 1);
  for (const t of [0.1, 0.37, 0.8]) assert.ok(Math.abs(linear(t) - t) < 1e-4);
  const ease = cubicBezier(0.25, 0.1, 0.25, 1); // CSS "ease"
  assert.ok(Math.abs(ease(0.5) - 0.8024) < 2e-3);
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.ok(easeOutCubic(0.5) > 0.5);
});

test('biểu đồ (hiệu ứng): nội suy chuỗi, khác độ dài không nhảy, khớp vị trí điểm', () => {
  assert.deepEqual(lerpSeries([0, 0], [1, 0.5], 0.5), [0.5, 0.25]);
  assert.deepEqual(lerpSeries([0.2, 0.4], [1, 1, 1], 0), [0.2, 0.4, 0.4]);
  assert.deepEqual(lerpSeries([], [1, 0.5], 1), [1, 0.5]);
  assert.deepEqual(lerpSeries([0.2, 0.4, 0.6], [1], 1), [1]);
  const r = trendRatios([100, 200, Number.NaN]);
  assert.ok(r.every((v) => v >= 0 && v <= 1));
  assert.deepEqual(ratiosToPoints(r, 0, 100, 10, 110), trendPoints([100, 200, Number.NaN], 0, 100, 10, 110));
  const over = ratiosToPoints([1.1], 0, 100, 10, 110);
  assert.ok(over[0].y < 10);
});
