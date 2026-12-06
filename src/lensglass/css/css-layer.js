// Fallback used by GlassLayer.create() when WebGPU is unavailable: same API, CSS/SVG route.
// The backdrop becomes a real element inside the container and bound elements become CssGlass.

import { applyGlass, sampleDomLuminance, followPointerLight } from './glass-css.js';
import { resolveParams } from '../core/params.js';
import { luma255 } from '../core/math.js';

const LUM_W = 96, LUM_H = 64;

export class CssGlassLayer {
  constructor(o) {
    if (!o?.container) throw new Error('GlassLayer: `container` is required');
    this.mode = 'css';
    this.container = o.container;
    this.fit = o.fit || 'cover';
    this._preset = o.preset || 'regular';
    this._overrides = { ...o.params };
    this.params = resolveParams(this._preset, this._overrides);
    this.bound = new Map();
    // remember what we change on the container so destroy() can put it back
    this._containerStyle = { position: this.container.style.position, isolation: this.container.style.isolation };
    if (getComputedStyle(this.container).position === 'static') this.container.style.position = 'relative';
    this.container.style.isolation = 'isolate';
    this.setBackdrop(o.backdrop);
    this.setLight(o.light ?? 'pointer');
  }

  setBackdrop(src) {
    cancelAnimationFrame(this._raf);
    if (this._ownBg) this._bgEl?.remove();
    this._bgEl = null; this._ownBg = false; this._lum = null;
    if (!src) return;
    let el;
    if (typeof src === 'string') { el = new Image(); el.crossOrigin = 'anonymous'; el.src = src; el.alt = ''; }
    else if (typeof src === 'function') {
      el = document.createElement('canvas');
      const ctx = el.getContext('2d'), t0 = performance.now();
      const draw = () => {
        const r = this.container.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
        if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        src(ctx, r.width, r.height, (performance.now() - t0) / 1000);
        this._raf = requestAnimationFrame(draw);
      };
      draw();
    } else if (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap || typeof OffscreenCanvas !== 'undefined' && src instanceof OffscreenCanvas) {
      // not elements: paint them into a canvas we can place in the page
      el = document.createElement('canvas');
      el.width = src.width; el.height = src.height;
      el.getContext('2d').drawImage(src, 0, 0);
    } else if (src instanceof Element) {
      if (src.isConnected) { this._bgEl = src; return; }   // already on the page: glass sees it live
      el = src;
    } else {
      throw new TypeError('GlassLayer: unsupported backdrop source');
    }
    el.setAttribute('aria-hidden', 'true');
    // no pointer-events:none here: DOM hit-testing must see the backdrop for tone sampling
    Object.assign(el.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: this.fit, zIndex: '-1', display: 'block' });
    this.container.prepend(el);
    this._bgEl = el; this._ownBg = true;
    if (el instanceof HTMLImageElement && !el.complete) el.addEventListener('load', () => { this._lumDirty = true; for (const g of this.bound.values()) g.update({}); }, { once: true });
  }

  /** Mean luminance of the backdrop under `el`, read from the backdrop pixels (null if unreadable). */
  _lumAt(el) {
    const src = this._bgEl;
    if (!src || !(src instanceof HTMLImageElement || src instanceof HTMLVideoElement || src instanceof HTMLCanvasElement)) return null;
    const now = performance.now();
    const live = src instanceof HTMLVideoElement || src instanceof HTMLCanvasElement;
    const r = this.container.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    if (!this._lum || (live && now - this._lumT > 200) || this._lumDirty) {
      const sw = src.videoWidth || src.naturalWidth || src.width, sh = src.videoHeight || src.naturalHeight || src.height;
      if (!sw || !sh) return null;
      const c = this._lumCanvas ||= Object.assign(document.createElement('canvas'), { width: LUM_W, height: LUM_H });
      const ctx = c.getContext('2d', { willReadFrequently: true });
      const k = this.fit === 'contain' ? Math.min(r.width / sw, r.height / sh) : this.fit === 'fill' ? 0 : Math.max(r.width / sw, r.height / sh);
      const dw = k ? sw * k : r.width, dh = k ? sh * k : r.height;
      ctx.setTransform(LUM_W / r.width, 0, 0, LUM_H / r.height, 0, 0);
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, r.width, r.height);
      try {
        ctx.drawImage(src, (r.width - dw) / 2, (r.height - dh) / 2, dw, dh);
        this._lum = ctx.getImageData(0, 0, LUM_W, LUM_H).data;
      } catch { return null; } // cross-origin without CORS
      this._lumT = now; this._lumDirty = false;
    }
    const b = el.getBoundingClientRect();
    const sx = LUM_W / r.width, sy = LUM_H / r.height;
    const x0 = Math.max(0, Math.floor((b.left - r.left) * sx)), x1 = Math.min(LUM_W - 1, Math.ceil((b.right - r.left) * sx));
    const y0 = Math.max(0, Math.floor((b.top - r.top) * sy)), y1 = Math.min(LUM_H - 1, Math.ceil((b.bottom - r.top) * sy));
    let sum = 0, n = 0;
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const q = (j * LUM_W + i) * 4; sum += luma255(this._lum[q], this._lum[q + 1], this._lum[q + 2]); n++; }
    return n ? sum / n : null;
  }

  bind(el, o = {}) {
    if (this.bound.has(el)) this.bound.get(el).destroy();
    const g = applyGlass(el, {
      preset: this._preset, params: this._overrides, interactive: o.interactive ?? true, radius: o.radius, hidden: !!o.hidden,
      // backdrop pixels when we can read them, otherwise the live page behind the element
      tone: () => this._lumAt(el) ?? sampleDomLuminance(el),
    });
    this.bound.set(el, g);
    return {
      element: el,
      update: u => g.update({ ...('interactive' in u ? { interactive: u.interactive } : {}), ...('hidden' in u ? { hidden: u.hidden } : {}), ...('radius' in u ? { radius: u.radius } : {}) }),
      show: () => g.setHidden(false),
      hide: () => g.setHidden(true),
      unbind: () => { g.destroy(); this.bound.delete(el); },
    };
  }

  add() {
    console.warn('[lensglass] free-standing shapes need WebGPU; ignored in CSS fallback');
    const noop = () => {};
    return { set: noop, morphTo: noop, press: noop, show: noop, hide: noop, tone: 0, remove: noop };
  }

  setParams(overrides) { Object.assign(this._overrides, overrides); this._sync(); }
  setPreset(preset, overrides) { this._preset = preset; if (overrides) this._overrides = { ...overrides }; this._sync(); }
  /** number = fixed angle (radians); 'pointer' follows the pointer; 'auto' / 'device' fall back to a fixed top-left light. */
  setLight(mode) {
    this._stopLight?.(); this._stopLight = null;
    if (mode === 'pointer' && !matchMedia('(prefers-reduced-motion: reduce)').matches) this._stopLight = followPointerLight();
    else if (typeof mode === 'number') for (const g of this.bound.values()) g.setLight(mode);
  }
  refresh() { this._lumDirty = true; }

  _sync() {
    this.params = resolveParams(this._preset, this._overrides);
    for (const g of this.bound.values()) g.update({ preset: this._preset, params: this._overrides, replace: true });
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    this._stopLight?.();
    for (const g of this.bound.values()) g.destroy();
    this.bound.clear();
    if (this._ownBg) this._bgEl?.remove();
    Object.assign(this.container.style, this._containerStyle);
  }
}
