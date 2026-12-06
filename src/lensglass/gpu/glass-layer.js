// High-level WebGPU route: a canvas behind your DOM that draws a backdrop (image / video /
// canvas / draw function) and glass under the elements you bind to it.

import { GlassRenderer, MAX_SHAPES } from './renderer.js';
import { resolveParams, PRESETS } from '../core/params.js';
import { ToneTracker, Spring, luma255 } from '../core/math.js';
import { injectStyles } from '../css/styles.js';
import { CssGlassLayer } from '../css/css-layer.js';

const LUM_W = 96, LUM_H = 64;

function mq(q) { return typeof matchMedia === 'function' ? matchMedia(q) : { matches: false, addEventListener() {} }; }

function parseRadius(el, w, h) {
  const r = getComputedStyle(el).borderTopLeftRadius;
  if (!r) return 0;
  if (r.endsWith('%')) return (parseFloat(r) / 100) * Math.min(w, h);
  return parseFloat(r) || 0;
}

/**
 * @typedef {HTMLImageElement|HTMLVideoElement|HTMLCanvasElement|ImageBitmap|string|
 *   ((ctx: CanvasRenderingContext2D, width: number, height: number, time: number) => void)} BackdropSource
 */

export class GlassLayer {
  /**
   * @param {object} o
   * @param {HTMLElement} o.container element the glass canvas fills (becomes the backdrop)
   * @param {BackdropSource} o.backdrop
   * @param {boolean} [o.animated] re-upload the backdrop every frame (default: true for video/canvas/function)
   * @param {'cover'|'contain'|'fill'} [o.fit]
   * @param {string|object} [o.preset] 'regular' | 'clear' | 'thick' | 'physical' | partial params
   * @param {object} [o.params] parameter overrides
   * @param {'pointer'|'auto'|'device'|number} [o.light]
   * @param {boolean} [o.adaptive] flip light/dark glass with the backdrop (default true)
   * @param {number} [o.maxDpr]
   * @param {'css'|'none'} [o.fallback] what to do without WebGPU (default 'css')
   */
  static async create(o) {
    if (GlassRenderer.supported) {
      const layer = new GlassLayer(o);
      try {
        layer.renderer = await GlassRenderer.create(layer.canvas);
        layer.renderer.onLost = info => layer._onLost(info);
        layer._start();
        return layer;
      } catch (err) {
        layer._teardownDom();
        if (o.fallback === 'none') throw err;
        console.warn('[lensglass] WebGPU unavailable, using CSS fallback:', err.message);
      }
    } else if (o.fallback === 'none') {
      throw new Error('WebGPU is not supported in this browser');
    }
    return new CssGlassLayer(o);
  }

  constructor(o) {
    if (!o?.container) throw new Error('GlassLayer: `container` is required');
    this.mode = 'gpu';
    injectStyles();
    this.container = o.container;
    this.fit = o.fit || 'cover';
    this.adaptive = o.adaptive !== false;
    this.maxDpr = o.maxDpr || 2;
    this.light = o.light ?? 'pointer';
    this._preset = o.preset || 'regular';
    this._overrides = { ...o.params };
    this.params = resolveParams(this._preset, this._overrides);
    this.items = new Set();
    this.dpr = 1;
    this._time0 = performance.now();
    this._pointer = null;
    this._dirty = true;
    this._visible = true;

    // remember what we change on the container so destroy() can put it back
    this._containerStyle = { position: this.container.style.position, isolation: this.container.style.isolation };
    if (getComputedStyle(this.container).position === 'static') this.container.style.position = 'relative';
    this.container.style.isolation = 'isolate';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'lg-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    Object.assign(this.canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', zIndex: '-1', pointerEvents: 'none', display: 'block' });
    this.container.prepend(this.canvas);

    this.lum = document.createElement('canvas'); this.lum.width = LUM_W; this.lum.height = LUM_H;
    this.lumCtx = this.lum.getContext('2d', { willReadFrequently: true });
    this._lumData = null; this._frame = 0;

    this._reducedMotion = mq('(prefers-reduced-motion: reduce)');
    this._reducedTransparency = mq('(prefers-reduced-transparency: reduce)');
    this._onRT = () => this._applyParams();
    this._reducedTransparency.addEventListener?.('change', this._onRT);
    this._applyParams();
    this.setBackdrop(o.backdrop, { animated: o.animated });
  }

  // ------------------------------------------------------------------ public API

  /** Draw glass under a DOM element (positioned inside the container). */
  bind(el, o = {}) {
    if (this.items.size >= MAX_SHAPES) throw new Error(`GlassLayer: at most ${MAX_SHAPES} glass shapes`);
    for (const it of this.items) if (it.el === el) this._remove(it);
    const item = {
      kind: 'el', el, radius: o.radius, tint: o.tint || null, interactive: false,
      pressScale: o.pressScale ?? 1.06, hoverGlow: o.hoverGlow ?? 0.25, press: new Spring(0, 420, 16), appear: new Spring(o.hidden ? 0 : 1, 120, 20),
      tone: new ToneTracker(), px: 0, py: 0, _r: null, applied: 1, userScale: el.style.scale,
    };
    el.classList.add('lg-bound');
    this._setInteractive(item, o.interactive ?? true);
    this.items.add(item);
    return {
      element: el,
      update: (u = {}) => {
        for (const k of ['radius', 'tint', 'pressScale', 'hoverGlow']) if (k in u) item[k] = u[k];
        if ('radius' in u) item._r = null;
        if ('hidden' in u) item.appear.t = u.hidden ? 0 : 1;
        if ('interactive' in u) this._setInteractive(item, !!u.interactive);
      },
      show: () => { item.appear.t = 1; },
      hide: () => { item.appear.t = 0; },
      unbind: () => this._remove(item),
    };
  }

  _setInteractive(item, on) {
    const el = item.el;
    if (on && !item.down) {
      item.down = e => { if (e.button > 0) return; item.press.t = 1; this._setPtr(item, e); };
      item.move = e => { this._setPtr(item, e); if (item.press.t === 0 && e.pointerType === 'mouse') item.press.t = item.hoverGlow; };
      item.up = e => { item.press.t = e?.type === 'pointerup' && e.pointerType === 'mouse' ? item.hoverGlow : 0; };
      el.addEventListener('pointerdown', item.down);
      el.addEventListener('pointermove', item.move);
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(ev, item.up);
    } else if (!on && item.down) {
      el.removeEventListener('pointerdown', item.down);
      el.removeEventListener('pointermove', item.move);
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.removeEventListener(ev, item.up);
      item.down = item.move = item.up = null; item.press.t = 0;
    }
    item.interactive = on;
  }

  /** Free-standing glass shape (no DOM). Geometry in CSS px relative to the container. */
  add(o) {
    if (this.items.size >= MAX_SHAPES) throw new Error(`GlassLayer: at most ${MAX_SHAPES} glass shapes`);
    const g = { x: new Spring(o.x, 210, 21), y: new Spring(o.y, 210, 21), w: new Spring(o.w, 210, 21), h: new Spring(o.h, 210, 21), r: new Spring(o.radius ?? 9999, 210, 21) };
    const item = { kind: 'shape', g, tint: o.tint || null, press: new Spring(0, 420, 16), appear: new Spring(o.appear ?? 1, 120, 20), tone: new ToneTracker(), px: 0, py: 0, onTone: o.onTone };
    this.items.add(item);
    const set = (r, jump) => {
      for (const k of ['x', 'y', 'w', 'h']) if (r[k] !== undefined) { g[k].t = r[k]; if (jump) { g[k].x = r[k]; g[k].v = 0; } }
      if (r.radius !== undefined) { g.r.t = r.radius; if (jump) { g.r.x = r.radius; g.r.v = 0; } }
    };
    return {
      set: r => set(r, true),
      morphTo: r => set(r, false),
      press: (v = 1, x, y) => { item.press.t = v; if (x !== undefined) { item.px = x; item.py = y; } },
      show: () => { item.appear.t = 1; },
      hide: () => { item.appear.t = 0; },
      get tone() { return item.tone.value; },
      remove: () => this._remove(item),
    };
  }

  setParams(overrides) { Object.assign(this._overrides, overrides); this._applyParams(); }
  setPreset(preset, overrides) { this._preset = preset; if (overrides) this._overrides = { ...overrides }; this._applyParams(); }
  setLight(mode) { this.light = mode; }

  /**
   * Replace the backdrop source. Videos, canvases and draw functions are re-uploaded every
   * frame; pass `{ animated: false }` for a canvas you only change occasionally (then call refresh()).
   */
  setBackdrop(src, { animated } = {}) {
    // fresh 2D canvas: one cross-origin image taints a canvas for good, so never reuse it
    const old = this.bg;
    this.bg = document.createElement('canvas');
    this.bg.width = old?.width || 1; this.bg.height = old?.height || 1;
    this.bgCtx = this.bg.getContext('2d');
    this._animated = false;
    this._drawFn = null;
    if (typeof src === 'string') {
      const img = new Image(); img.crossOrigin = 'anonymous'; img.decoding = 'async'; img.src = src;
      src = img;
    }
    this.source = src || null;
    if (typeof src === 'function') { this._drawFn = src; this._animated = true; }
    else if (src instanceof HTMLVideoElement || src instanceof HTMLCanvasElement) this._animated = true;
    if (animated !== undefined) this._animated = animated;
    if (src instanceof HTMLImageElement && !src.complete) src.addEventListener('load', () => this.refresh(), { once: true });
    this.refresh();
  }

  /** Mark the backdrop as changed (for static sources you redraw yourself). */
  refresh() { this._dirty = true; }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    cancelAnimationFrame(this._raf);
    this._ro?.disconnect(); this._io?.disconnect();
    removeEventListener('pointermove', this._onWinPointer);
    removeEventListener('deviceorientation', this._onDevice);
    for (const it of [...this.items]) this._remove(it);
    this.renderer?.destroy();
    this._teardownDom();
  }

  // ------------------------------------------------------------------ internals

  _teardownDom() {
    this.canvas.remove();
    this._reducedTransparency?.removeEventListener?.('change', this._onRT);
    Object.assign(this.container.style, this._containerStyle);
  }

  async _onLost(info) {
    if (this._destroyed || info?.reason === 'destroyed') return;
    console.warn('[lensglass] GPU device lost, recreating:', info?.message || '');
    try {
      this.renderer = await GlassRenderer.create(this.canvas);
      this.renderer.onLost = i => this._onLost(i);
      this._dirty = true;
      this._loop();
    } catch (err) {
      console.warn('[lensglass] could not recreate the GPU renderer:', err.message);
    }
  }

  _applyParams() {
    const rt = this._reducedTransparency?.matches ? PRESETS.reducedTransparency : {};
    this.params = { ...resolveParams(this._preset, this._overrides), ...rt };
  }

  _remove(item) {
    if (!this.items.delete(item)) return;
    if (item.kind === 'el') {
      const el = item.el;
      el.classList.remove('lg-bound'); el.style.removeProperty('--lg-fg'); delete el.dataset.lgTone;
      if (item.applied !== 1) el.style.scale = item.userScale || '';   // only undo a press we left behind
      this._setInteractive(item, false);
    }
  }

  _setPtr(item, e) {
    const c = this.container.getBoundingClientRect();
    item.px = e.clientX - c.left; item.py = e.clientY - c.top;
  }

  _start() {
    this._ro = new ResizeObserver(() => { this._resize(); for (const it of this.items) it._r = null; });
    this._ro.observe(this.container);
    this._io = new IntersectionObserver(es => { this._visible = es[0].isIntersecting; if (this._visible) this._loop(); });
    this._io.observe(this.container);
    this._onWinPointer = e => { this._pointer = { x: e.clientX, y: e.clientY }; };
    addEventListener('pointermove', this._onWinPointer, { passive: true });
    this._onDevice = e => { if (e.gamma != null) this._deviceAngle = Math.atan2(-(e.beta - 45) / 45, -e.gamma / 45); };
    addEventListener('deviceorientation', this._onDevice);
    this._resize();
    this._last = performance.now();
    this._loop();
  }

  _loop() {
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(now => this._frameTick(now));
  }

  _resize() {
    const r = this.container.getBoundingClientRect();
    this.dpr = Math.min(devicePixelRatio || 1, this.maxDpr);
    const w = Math.max(1, Math.round(r.width * this.dpr)), h = Math.max(1, Math.round(r.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = this.bg.width = w; this.canvas.height = this.bg.height = h;
      this._dirty = true;
    }
    this.cssW = r.width; this.cssH = r.height;
  }

  _drawBackdrop(time) {
    const ctx = this.bgCtx, W = this.cssW, H = this.cssH;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this._drawFn) { this._drawFn(ctx, W, H, time); return true; }
    const s = this.source;
    if (!s) { ctx.fillStyle = '#888'; ctx.fillRect(0, 0, W, H); return true; }
    const sw = s.videoWidth || s.naturalWidth || s.width, sh = s.videoHeight || s.naturalHeight || s.height;
    if (!sw || !sh) return false;
    let dw = W, dh = H;
    if (this.fit !== 'fill') {
      const k = this.fit === 'contain' ? Math.min(W / sw, H / sh) : Math.max(W / sw, H / sh);
      dw = sw * k; dh = sh * k;
      if (this.fit === 'contain') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
    }
    ctx.drawImage(s, (W - dw) / 2, (H - dh) / 2, dw, dh);
    return true;
  }

  _regionLuma(x, y, w, h) {
    const d = this._lumData; if (!d) return 1;
    const sx = LUM_W / this.cssW, sy = LUM_H / this.cssH;
    const x0 = Math.max(0, Math.floor((x - 8) * sx)), x1 = Math.min(LUM_W - 1, Math.ceil((x + w + 8) * sx));
    const y0 = Math.max(0, Math.floor((y - 8) * sy)), y1 = Math.min(LUM_H - 1, Math.ceil((y + h + 8) * sy));
    let sum = 0, n = 0;
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const k = (j * LUM_W + i) * 4; sum += luma255(d[k], d[k + 1], d[k + 2]); n++; }
    return n ? sum / n : 1;
  }

  _lightAngle(time) {
    const m = this._reducedMotion.matches && typeof this.light !== 'number' ? 'fixed' : this.light;
    if (typeof m === 'number') return m;
    if (m === 'auto') return -2.3 + Math.sin(time * 0.7) * 0.9;
    if (m === 'device' && this._deviceAngle != null) return this._deviceAngle;
    if (m === 'pointer' && this._pointer) {
      const c = this.container.getBoundingClientRect();
      const W = c.width, H = c.height;
      return Math.atan2(this._pointer.y - c.top - H / 2 + H * 0.6, this._pointer.x - c.left - W / 2 + W * 0.6) + Math.PI;
    }
    return this.params.lightAngle;
  }

  _frameTick(now) {
    // offscreen: stop; the IntersectionObserver restarts the loop (rAF itself pauses in hidden tabs)
    if (!this._visible) { this._last = now; return; }
    const dt = Math.max(0, Math.min(0.05, (now - this._last) / 1000)); this._last = now;
    const time = (now - this._time0) / 1000;
    if (this._destroyed || this.renderer.lost) return;   // _onLost restarts the loop

    if (this._animated || this._dirty) {
      if (this._drawBackdrop(time)) {
        try {
          this.renderer.setBackdrop(this.bg);
          if (this.adaptive && (this._dirty || this._frame % 4 === 0)) {
            this.lumCtx.drawImage(this.bg, 0, 0, LUM_W, LUM_H);
            this._lumData = this.lumCtx.getImageData(0, 0, LUM_W, LUM_H).data;
          }
        } catch (err) {
          console.error('[lensglass] backdrop must be same-origin or CORS-enabled:', err);
          this._animated = false;
        }
        this._dirty = false;
      }
    }
    this._frame++;

    const c = this.container.getBoundingClientRect();
    const list = [];
    for (const it of this.items) {
      let x, y, w, h, r;
      if (it.kind === 'el') {
        const b = it.el.getBoundingClientRect();
        // undo our own press scale (not the user's) when measuring
        const s = it.applied || 1;
        w = b.width / s; h = b.height / s; x = b.left - c.left + (b.width - w) / 2; y = b.top - c.top + (b.height - h) / 2;
        if (it._r == null || it._rw !== w || it._rh !== h) { it._r = it.radius ?? parseRadius(it.el, w, h); it._rw = w; it._rh = h; }
        r = it._r;
        if (!w || !h || getComputedStyle(it.el).visibility === 'hidden') continue;
      } else {
        for (const k of ['x', 'y', 'w', 'h', 'r']) it.g[k].step(dt);
        x = it.g.x.x; y = it.g.y.x; w = it.g.w.x; h = it.g.h.x; r = it.g.r.x;
      }
      it.press.step(dt); it.appear.step(dt);
      const pr = Math.max(0, it.press.x);
      const scale = 1 + ((it.pressScale ?? 1.06) - 1) * pr;
      const sw = w * scale, sh = h * scale;
      const sx = x + (w - sw) / 2, sy = y + (h - sh) / 2;

      it.tone.large = Math.min(sw, sh) > 150;
      let dark = this.params.variant === 1 ? 1 : 0;
      if (this.adaptive && this.params.variant !== 1) dark = it.tone.update(this._regionLuma(sx, sy, sw, sh), dt);
      else it.tone.value = dark;

      const appear = Math.min(1, Math.max(0, it.appear.x));
      list.push({ x: sx, y: sy, w: sw, h: sh, radius: r, press: pr, dark, appear, tint: it.tint, px: it.px, py: it.py });

      if (it.kind === 'el') {
        const fg = Math.round(255 * dark);
        it.el.style.setProperty('--lg-fg', `${fg} ${fg} ${fg}`);
        const tone = dark > 0.5 ? 'dark' : 'light';
        if (it.el.dataset.lgTone !== tone) it.el.dataset.lgTone = tone;
        if (scale !== it.applied) {
          const user = parseFloat(it.userScale) || 1;
          it.el.style.scale = scale === 1 ? (it.userScale || '') : String(user * scale);
          it.applied = scale;
        }
      } else it.onTone?.(dark);
    }

    const p = this.params;
    const la = this._lightAngle(time);
    this.renderer.render(la === p.lightAngle ? p : { ...p, lightAngle: la }, list, time, this.dpr);
    this._loop();
  }
}
