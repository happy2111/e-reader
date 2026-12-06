// CPU versions of the glass math. The WGSL shader in gpu/renderer.js implements the same
// formulas; the CSS route uses these to bake SVG displacement maps.

/** Signed distance to a rounded box centred at the origin; n = 2 circular, > 2 continuous corners. */
export function sdRoundBox(px, py, hw, hh, r0, n = 2) {
  const r = Math.min(r0, hw, hh);
  const qx = Math.abs(px) - hw + r, qy = Math.abs(py) - hh + r;
  const mx = Math.max(qx, 0), my = Math.max(qy, 0);
  const c = (mx ** n + my ** n) ** (1 / n);
  return c + Math.min(Math.max(qx, qy), 0) - r;
}

/** Convex squircle bezel profile: 0 at the rim, 1 where the top becomes flat. */
export function profile(t, p) {
  const x = Math.min(1, Math.max(0, t));
  return (1 - (1 - x) ** p) ** (1 / p);
}

/** 0..1 — how "large" a shape is; larger glass is thicker and softer. */
export function sizeFactor(minHalf, scaling = 1) {
  const e0 = 18, e1 = 220;
  const x = Math.min(1, Math.max(0, (minHalf - e0) / (e1 - e0)));
  return x * x * (3 - 2 * x) * scaling;
}

function refract(ix, iy, iz, nx, ny, nz, eta) {
  const cosi = -(ix * nx + iy * ny + iz * nz);
  const k = 1 - eta * eta * (1 - cosi * cosi);
  if (k < 0) return [0, 0, 0];
  const a = eta * cosi - Math.sqrt(k);
  return [eta * ix + a * nx, eta * iy + a * ny, eta * iz + a * nz];
}

/**
 * Lens offset (in px) for a point at signed distance `d` (negative inside) whose outward
 * edge normal is (gx, gy). Mirrors the shader. `size` is sizeFactor() of the shape.
 * Returns [dx, dy]: where to sample the backdrop relative to the pixel.
 */
export function lensOffset(d, gx, gy, p, size = 0) {
  if (d >= 0) return [0, 0];
  const bezel = p.bezel * (1 + 0.7 * size);
  const thick = p.thickness * (1 + 1.2 * size);
  const t = Math.min(1, -d / bezel);
  if (t >= 1) return [0, 0];               // flat top: no bending
  const h = profile(t, p.profile);
  const et = 0.002, lo = Math.max(t - et, 0);
  const dh = (profile(t + et, p.profile) - profile(lo, p.profile)) / (t + et - lo);
  const slope = Math.min(dh * thick / bezel, 12);
  let nx = gx * slope, ny = gy * slope, nz = 1;
  const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
  const [rx, ry, rz] = refract(0, 0, -1, nx, ny, nz, 1 / p.ior);
  const travel = h * thick + p.depth;
  const s = travel / Math.max(-rz, 0.05) * p.refraction * p.lensSign;
  return [rx * s, ry * s];
}

/**
 * Bake a displacement map for a w×h rounded rect (CSS px) into RGBA bytes.
 * R/G encode x/y offset around 128; `scale` is the feDisplacementMap scale to use.
 */
export function bakeDisplacement(w, h, radius, p, res = 1) {
  const W = Math.max(1, Math.round(w * res)), H = Math.max(1, Math.round(h * res));
  const hw = w / 2, hh = h / 2;
  const size = sizeFactor(Math.min(hw, hh), p.sizeScaling);
  const off = new Float32Array(W * H * 2);
  let max = 0;
  const e = 0.5;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = (i + 0.5) / res - hw, y = (j + 0.5) / res - hh;
      const d = sdRoundBox(x, y, hw, hh, radius, p.cornerN);
      let ox = 0, oy = 0;
      if (d < 0) {
        let gx = sdRoundBox(x + e, y, hw, hh, radius, p.cornerN) - sdRoundBox(x - e, y, hw, hh, radius, p.cornerN);
        let gy = sdRoundBox(x, y + e, hw, hh, radius, p.cornerN) - sdRoundBox(x, y - e, hw, hh, radius, p.cornerN);
        const gl = Math.hypot(gx, gy) || 1; gx /= gl; gy /= gl;
        [ox, oy] = lensOffset(d, gx, gy, p, size);
      }
      const k = (j * W + i) * 2;
      off[k] = ox; off[k + 1] = oy;
      max = Math.max(max, Math.abs(ox), Math.abs(oy));
    }
  }
  const data = new Uint8ClampedArray(W * H * 4);
  const norm = max > 0 ? 127 / max : 0;
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = 128 + off[i * 2] * norm;
    data[i * 4 + 1] = 128 + off[i * 2 + 1] * norm;
    data[i * 4 + 2] = 128;
    data[i * 4 + 3] = 255;
  }
  // feDisplacementMap: P'(x) = P(x + scale * (C/255 - 0.5)) → scale = 2 * max * 255/254
  return { width: W, height: H, data, scale: max * 2 * (255 / 254), maxOffset: max };
}

/** Relative luminance (perceptual-ish, on sRGB-encoded 0..255 input) → 0..1. */
export function luma255(r, g, b) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/**
 * Adaptive light/dark tone with hysteresis. Small glass flips quickly between light and dark;
 * large glass uses wider thresholds and changes slowly (as on Apple platforms).
 */
export class ToneTracker {
  constructor({ large = false, initial = 0 } = {}) {
    this.large = large; this.target = initial; this.value = initial; this.primed = false;
  }
  /** @param L background luminance 0..1 @param dt seconds → returns dark amount 0..1 */
  update(L, dt) {
    const lo = this.large ? 0.35 : 0.45, hi = this.large ? 0.65 : 0.55;
    if (!this.primed) {
      // first reading: no hysteresis and no animation, so glass never starts in the wrong tone
      this.primed = true;
      this.target = this.value = L < 0.5 ? 1 : 0;
      return this.value;
    }
    if (this.target < 0.5 && L < lo) this.target = 1;
    else if (this.target >= 0.5 && L > hi) this.target = 0;
    this.value += (this.target - this.value) * Math.min(1, dt * (this.large ? 3 : 9));
    return this.value;
  }
}

/** Damped spring; underdamped values give the "liquid" bounce. */
export class Spring {
  constructor(x = 0, k = 260, c = 22) { this.x = x; this.v = 0; this.t = x; this.k = k; this.c = c; }
  step(dt) {
    // sub-step for stability with large dt
    const n = Math.ceil(dt / 0.008);
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = this.k * (this.t - this.x) - this.c * this.v;
      this.v += a * h; this.x += this.v * h;
    }
    return this.x;
  }
  get settled() { return Math.abs(this.t - this.x) < 1e-3 && Math.abs(this.v) < 1e-3; }
}
