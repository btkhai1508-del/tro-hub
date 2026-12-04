/** Pure helpers for the Tổng quan usage chart: y-domain, point placement and smooth SVG paths. */

export interface ChartPoint { x: number; y: number }

/**
 * Y domain for one small chart: 15% headroom above and below the data range.
 * All zero (or empty) → [0, 1] so a flat line sits on the baseline; a constant
 * non-zero series → ±20% so the line sits in the middle. Never returns NaN.
 */
export function trendDomain(values: number[]): [number, number] {
  const clean = values.map((v) => (Number.isFinite(v) ? v : 0));
  if (clean.length === 0) return [0, 1];
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  if (max === min) {
    if (max === 0) return [0, 1];
    const pad = Math.abs(max) * 0.2;
    return [Math.max(0, min - pad), max + pad];
  }
  const pad = (max - min) * 0.15;
  return [Math.max(0, min - pad), max + pad];
}

/** X position of month i of n between x0 and x1; one month sits in the middle. */
export function trendX(i: number, n: number, x0: number, x1: number): number {
  if (n <= 1) return (x0 + x1) / 2;
  return x0 + ((x1 - x0) * i) / (n - 1);
}

/** Places the values in the box [x0, x1] × [yTop, yBottom] with the given domain. */
export function trendPoints(values: number[], x0: number, x1: number, yTop: number, yBottom: number, domain = trendDomain(values)): ChartPoint[] {
  const [lo, hi] = domain;
  const span = hi - lo || 1;
  return values.map((raw, i) => {
    const v = Number.isFinite(raw) ? raw : 0;
    const ratio = Math.min(1, Math.max(0, (v - lo) / span));
    return { x: trendX(i, values.length, x0, x1), y: yBottom - ratio * (yBottom - yTop) };
  });
}

const f = (n: number) => n.toFixed(1);

/** Catmull-Rom spline through the points, written as cubic Bézier segments. */
export function smoothPath(points: ChartPoint[]): string {
  if (points.length === 0) return '';
  let d = `M${f(points[0].x)} ${f(points[0].y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(p2.x)} ${f(p2.y)}`;
  }
  return d;
}

/** Closed area under the smooth curve down to baseY (empty for fewer than two points). */
export function areaPath(points: ChartPoint[], baseY: number): string {
  if (points.length < 2) return '';
  return `${smoothPath(points)} L${f(points[points.length - 1].x)} ${f(baseY)} L${f(points[0].x)} ${f(baseY)} Z`;
}
