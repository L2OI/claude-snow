/**
 * Core procedural math, deterministic hashing, value noise, and envelope smoothing utilities.
 */

export function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const u = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * Deterministic 2D integer hash returning a float in [0, 1).
 */
export function hash2D(x, y) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 0x4bf19f61);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/**
 * 1D smooth value noise in [-1, 1].
 */
export function valueNoise1D(x, seed) {
  const xi = Math.floor(x);
  const a = hash2D(xi, seed);
  const b = hash2D(xi + 1, seed);
  return (a + (b - a) * smoothstep(0, 1, x - xi)) * 2 - 1;
}

/**
 * Tileable 2D smooth value noise in [0, 1) with integer wrap period.
 */
export function periodicNoise2D(x, y, period) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const sx = smoothstep(0, 1, x - xi);
  const sampleRow = (row) =>
    hash2D(xi % period, row % period) * (1 - sx) +
    hash2D((xi + 1) % period, row % period) * sx;
  const c0 = sampleRow(yi);
  return c0 + (sampleRow(yi + 1) - c0) * smoothstep(0, 1, y - yi);
}

/**
 * Quarter-circle edge falloff profile in [0, 1], used to round off snowdrift ends.
 */
export function edgeTaper(distFromEdge, margin) {
  const u = Math.min(1, distFromEdge / margin);
  return Math.sqrt(u * (2 - u));
}

/**
 * Smooth maximum (LogSumExp) used to blend overlapping snow mounds organically.
 */
export function softMax(values, softness) {
  return softness * Math.log(values.reduce((sum, v) => sum + Math.exp(v / softness), 0));
}

export function maxOfArray(arr) {
  let max = -Infinity;
  for (let i = arr.length - 1; i >= 0; i--) {
    max = Math.max(max, arr[i]);
  }
  return max;
}

/**
 * Parabolic lower-envelope / convex-hull smoothing on dug snow stage heights,
 * rounding sharp vertical cuts into soft natural snow rims.
 */
export function convexHullSmooth(values, curvature) {
  const n = values.length;
  const parabola = new Float64Array(n);
  for (let i = 2; i < n; i++) {
    parabola[i] = 2 * parabola[i - 1] - parabola[i - 2] + curvature[i - 1];
  }

  const lifted = values.map((v, i) => v + parabola[i]);
  const slope = (a, b) => (lifted[b] - lifted[a]) / (b - a);
  const prevHull = new Int32Array(n);

  for (let i = 1; i < n; i++) {
    let p = i - 1;
    while (p > 0 && slope(prevHull[p], p) > slope(p, i)) {
      p = prevHull[p];
    }
    prevHull[i] = p;
  }

  for (let end = n - 1; end > 0; end = prevHull[end]) {
    const start = prevHull[end];
    const k = slope(start, end);
    for (let i = start + 1; i < end; i++) {
      values[i] = lifted[start] + k * (i - start) - parabola[i];
    }
  }
}
