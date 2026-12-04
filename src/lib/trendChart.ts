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

/** Height of each value inside the domain as 0 (baseline) … 1 (top), clamped; NaN counts as 0. */
export function trendRatios(values: number[], domain = trendDomain(values)): number[] {
  const [lo, hi] = domain;
  const span = hi - lo || 1;
  return values.map((raw) => {
    const v = Number.isFinite(raw) ? raw : 0;
    return Math.min(1, Math.max(0, (v - lo) / span));
  });
}

/** Places height ratios in the box [x0, x1] × [yTop, yBottom]; not clamped, so a springy overshoot (>1) shows. */
export function ratiosToPoints(ratios: number[], x0: number, x1: number, yTop: number, yBottom: number): ChartPoint[] {
  return ratios.map((r, i) => ({ x: trendX(i, ratios.length, x0, x1), y: yBottom - r * (yBottom - yTop) }));
}

/** Places the values in the box [x0, x1] × [yTop, yBottom] with the given domain. */
export function trendPoints(values: number[], x0: number, x1: number, yTop: number, yBottom: number, domain = trendDomain(values)): ChartPoint[] {
  return ratiosToPoints(trendRatios(values, domain), x0, x1, yTop, yBottom);
}

/* ---------- Animation helpers (pure; the component drives them with requestAnimationFrame) ---------- */

/** Progress 0…1 of a phase that starts at `start` ms and lasts `duration` ms, at `elapsed` ms. */
export function phaseProgress(elapsed: number, start: number, duration: number): number {
  if (!Number.isFinite(elapsed)) return elapsed > 0 ? 1 : 0;
  if (duration <= 0) return elapsed >= start ? 1 : 0;
  return Math.min(1, Math.max(0, (elapsed - start) / duration));
}

/**
 * CSS-style cubic-bezier(x1, y1, x2, y2) easing as a function of t in [0, 1].
 * Solves x(s) = t by Newton steps with a bisection fallback; ends are exact (0 → 0, 1 → 1).
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const bx = (s: number) => 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3;
  const by = (s: number) => 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3;
  const dx = (s: number) => 3 * x1 * (1 - s) ** 2 + 6 * (x2 - x1) * s * (1 - s) + 3 * (1 - x2) * s * s;
  return (t: number) => {
    if (!(t > 0)) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i++) {
      const err = bx(s) - t;
      if (Math.abs(err) < 1e-6) return by(s);
      const d = dx(s);
      if (Math.abs(d) < 1e-6) break;
      s -= err / d;
    }
    let lo = 0, hi = 1;
    s = t;
    for (let i = 0; i < 40; i++) {
      const x = bx(s);
      if (Math.abs(x - t) < 1e-6) break;
      if (x < t) lo = s; else hi = s;
      s = (lo + hi) / 2;
    }
    return by(s);
  };
}

/** Springy ease-out that overshoots ~10% and settles: cubic-bezier(.34, 1.56, .64, 1). */
export const springEase = cubicBezier(0.34, 1.56, 0.64, 1);

/** Gentle ease-out for draws and fades. */
export const easeOutCubic = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

/**
 * Interpolates one series of height ratios from `from` to `to` at progress t (t may overshoot 1).
 * The result has the length of `to`; a point missing in `from` starts from from's last point
 * (or the baseline 0 when `from` is empty), so a changed month window morphs without a jump.
 */
export function lerpSeries(from: number[], to: number[], t: number): number[] {
  return to.map((v, i) => {
    const a = from[i] ?? from[from.length - 1] ?? 0;
    return a + (v - a) * t;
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
