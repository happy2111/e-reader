// CSS/SVG route: glass over *live DOM*.
// Chromium: backdrop-filter: blur() url(#svg-filter) saturate() with a baked displacement map
// (real lensing + dispersion). Other engines: blur + saturate + the same highlights/shadow.

import { resolveParams } from '../core/params.js';
import { bakeDisplacement, luma255, ToneTracker } from '../core/math.js';
import { injectStyles } from './styles.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';
let defs = null, uid = 0;

/** True where backdrop-filter accepts url(#svg) (Chromium-based browsers). */
export const supportsSvgBackdrop = (() => {
  if (typeof navigator === 'undefined') return false;
  const brands = navigator.userAgentData?.brands?.map(b => b.brand) || [];
  if (brands.some(b => /Chromium/.test(b))) return true;
  return /Chrome\/\d+/.test(navigator.userAgent) && !/Firefox\//.test(navigator.userAgent);
})();

function ensureDefs() {
  if (defs && defs.isConnected) return defs;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  defs = document.createElementNS(SVG_NS, 'defs');
  svg.appendChild(defs);
  document.body.appendChild(svg);
  return defs;
}

const mapCache = new Map();
function mapURL(w, h, r, p) {
  const key = [w, h, r, p.bezel, p.thickness, p.depth, p.ior, p.profile, p.lensSign, p.refraction, p.cornerN, p.sizeScaling].join('|');
  let v = mapCache.get(key);
  if (v) return v;
  const m = bakeDisplacement(w, h, r, p, 1);
  const c = document.createElement('canvas'); c.width = m.width; c.height = m.height;
  c.getContext('2d').putImageData(new ImageData(m.data, m.width, m.height), 0, 0);
  v = { url: c.toDataURL('image/png'), scale: m.scale };
  if (mapCache.size > 64) mapCache.delete(mapCache.keys().next().value);
  mapCache.set(key, v);
  return v;
}

const CHANNEL = {
  r: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
  g: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
  b: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
};

function buildFilter(id, w, h, r, p) {
  const { url, scale } = mapURL(w, h, r, p);
  const f = document.createElementNS(SVG_NS, 'filter');
  f.id = id;
  for (const [k, v] of Object.entries({ x: 0, y: 0, width: w, height: h, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' })) f.setAttribute(k, v);
  const disp = p.dispersion;
  const parts = [`<feImage href="${url}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>`];
  if (disp > 0.001) {
    const ch = [['r', 1 + disp * 0.5], ['g', 1], ['b', 1 - disp * 0.5]];
    for (const [c, k] of ch) {
      parts.push(`<feDisplacementMap in="SourceGraphic" in2="map" scale="${(scale * k).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="d${c}"/>`);
      parts.push(`<feColorMatrix in="d${c}" type="matrix" values="${CHANNEL[c]}" result="c${c}"/>`);
    }
    parts.push('<feComposite in="cr" in2="cg" operator="arithmetic" k2="1" k3="1" result="rg"/>');
    parts.push('<feComposite in="rg" in2="cb" operator="arithmetic" k2="1" k3="1"/>');
  } else {
    parts.push(`<feDisplacementMap in="SourceGraphic" in2="map" scale="${scale.toFixed(2)}" xChannelSelector="R" yChannelSelector="G"/>`);
  }
  f.innerHTML = parts.join('');
  return f;
}

export function lightDeg(rad) {
  // screen-space light direction (y down) → CSS conic-gradient angle (0deg = up, clockwise)
  return (Math.atan2(Math.cos(rad), -Math.sin(rad)) * 180 / Math.PI + 360) % 360;
}

// ---------------------------------------------------------------- DOM luminance sampling
// Any CSS colour (rgb, hsl, oklch, lab, color(), named…) is resolved by letting a 1×1 canvas paint it.
const colorCache = new Map();
let colorCtx = null;
function parseColor(str) {
  if (!str || str === 'transparent' || str === 'rgba(0, 0, 0, 0)') return { r: 0, g: 0, b: 0, a: 0 };
  let c = colorCache.get(str);
  if (c) return c;
  const m = str.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const v = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
    c = { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? (m[1].includes('%') && v[3] > 1 ? v[3] / 100 : v[3]) : 1 };
  } else {
    colorCtx ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    colorCtx.clearRect(0, 0, 1, 1);
    colorCtx.fillStyle = '#000'; colorCtx.fillStyle = str;
    colorCtx.fillRect(0, 0, 1, 1);
    const d = colorCtx.getImageData(0, 0, 1, 1).data;
    c = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
  }
  if (colorCache.size > 256) colorCache.clear();
  colorCache.set(str, c);
  return c;
}
// what the browser paints behind a transparent root: white, unless the page opts into dark
function canvasLuma() {
  const scheme = getComputedStyle(document.documentElement).colorScheme || '';
  const dark = /\bdark\b/.test(scheme) && (!/\blight\b/.test(scheme) || matchMedia('(prefers-color-scheme: dark)').matches);
  return dark ? 0.07 : 1;
}

/**
 * Estimate the luminance of the page *behind* `el` by walking the element stack under a few
 * points and taking the first opaque background colour. Returns null when only media
 * (img/video/canvas) is found.
 */
export function sampleDomLuminance(el) {
  const b = el.getBoundingClientRect();
  if (!b.width || !b.height) return null;
  const pts = [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.1], [0.5, 0.9]];
  let sum = 0, n = 0;
  for (const [fx, fy] of pts) {
    const x = b.left + b.width * fx, y = b.top + b.height * fy;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    let found = false;
    for (const node of document.elementsFromPoint(x, y)) {
      if (node === el || el.contains(node) || node.closest?.('.lg')) continue;
      if (/^(IMG|VIDEO|CANVAS|IFRAME)$/.test(node.tagName)) { found = true; break; }
      const c = parseColor(getComputedStyle(node).backgroundColor);
      if (c.a > 0.5) { sum += luma255(c.r, c.g, c.b); n++; found = true; break; }
    }
    if (!found) { sum += canvasLuma(); n++; }
  }
  return n ? sum / n : null;
}

// ---------------------------------------------------------------- shared tone loop
// Listeners and the safety interval only exist while some glass uses automatic tone.
const autoTone = new Set();
let toneRaf = 0, toneLast = 0, toneInterval = 0;
function toneTick(now) {
  toneRaf = 0;
  const dt = Math.max(0, Math.min(0.1, (now - toneLast) / 1000 || 0.016)); toneLast = now;
  let pending = false;
  for (const g of autoTone) if (g._updateTone(dt)) pending = true;
  if (pending) toneRaf = requestAnimationFrame(toneTick);
}
function kickTone() { if (!toneRaf && autoTone.size) { toneLast = performance.now(); toneRaf = requestAnimationFrame(toneTick); } }
const onInterval = () => { if (!document.hidden) kickTone(); };
function trackTone(g) {
  autoTone.add(g);
  if (toneInterval || !HAS_DOM) return;
  addEventListener('scroll', kickTone, { passive: true, capture: true });
  addEventListener('resize', kickTone);
  // also catch changes nothing announces (theme classes, swapped content, animations)
  toneInterval = setInterval(onInterval, 400);
}
function untrackTone(g) {
  autoTone.delete(g);
  if (autoTone.size || !toneInterval) return;
  removeEventListener('scroll', kickTone, { capture: true });
  removeEventListener('resize', kickTone);
  clearInterval(toneInterval); toneInterval = 0;
  cancelAnimationFrame(toneRaf); toneRaf = 0;
}

const OWN_VARS = ['--lg-veil', '--lg-spec', '--lg-rim', '--lg-shadow', '--lg-shadow-blur', '--lg-shadow-y', '--lg-inner', '--lg-light', '--lg-fg', '--lg-px', '--lg-py'];

// ---------------------------------------------------------------- the controller
export class CssGlass {
  /**
   * @param {HTMLElement} el
   * @param {object} [o]
   * @param {string|object} [o.preset]
   * @param {object} [o.params]
   * @param {'auto'|'light'|'dark'|(() => number|null)} [o.tone] auto = sample the DOM behind
   * @param {boolean} [o.interactive]
   * @param {number} [o.radius] override the element's border-radius for the lens shape
   * @param {boolean} [o.lens] force SVG lensing on/off (default: on where supported)
   * @param {boolean} [o.hidden] start with the glass dematerialized (content stays visible)
   */
  constructor(el, o = {}) {
    if (!el) throw new Error('applyGlass: element is required');
    injectStyles(el.ownerDocument);
    this.el = el;
    this.o = { tone: 'auto', interactive: true, lens: supportsSvgBackdrop, ...o };
    this.params = resolveParams(this.o.preset || 'regular', this.o.params);
    this.id = `lg-f-${++uid}`;
    this.tracker = new ToneTracker();
    this._gen = 0;
    el.classList.add('lg');
    if (this.o.hidden) el.classList.add('lg-hidden');
    if (this.o.interactive) this._bindPress();
    // re-bake the lens when the size changes; throttled so CSS size transitions stay smooth
    this._ro = new ResizeObserver(() => {
      if (this._t) return;
      this._t = setTimeout(() => { this._t = 0; this._rebuild(); }, 80);
    });
    this._ro.observe(el);
    if (this.o.tone === 'auto' || typeof this.o.tone === 'function') { trackTone(this); kickTone(); }
    else el.dataset.lgTone = this.o.tone;
    this._apply();
    // decide the tone synchronously so the first painted frame is already right
    if (autoTone.has(this)) this._updateTone(1);
  }

  /**
   * Change options. `params` merge into the current overrides unless `replace: true`,
   * which makes them the complete set of overrides on top of the preset.
   */
  update(o = {}) {
    if (this._destroyed) return;
    const params = o.replace ? { ...o.params } : { ...this.o.params, ...o.params };
    const wasAuto = autoTone.has(this);
    Object.assign(this.o, o, { params });
    delete this.o.replace;
    this.params = resolveParams(this.o.preset || 'regular', params);
    if ('interactive' in o) this._setInteractive(!!o.interactive);
    if ('hidden' in o) this.setHidden(!!o.hidden);
    if ('tone' in o) {
      const auto = o.tone === 'auto' || typeof o.tone === 'function';
      if (auto && !wasAuto) trackTone(this);
      if (!auto) { untrackTone(this); this.el.dataset.lgTone = o.tone; }
    }
    this._apply();
    kickTone();
  }

  /** Dematerialize / materialize the glass. The element's content stays visible. */
  setHidden(hidden) { this.el.classList.toggle('lg-hidden', hidden); }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    this._ro.disconnect(); clearTimeout(this._t);
    untrackTone(this);
    this.filter?.remove();
    const el = this.el;
    this._setInteractive(false);
    el.classList.remove('lg', 'lg-hidden');
    for (const k of ['backdropFilter', 'webkitBackdropFilter']) el.style[k] = '';
    for (const k of OWN_VARS) el.style.removeProperty(k);
    delete el.dataset.lgTone; delete el.dataset.lgVariant;
  }

  /** Light direction in radians (screen space, y down), same as params.lightAngle. */
  setLight(rad) { this.el.style.setProperty('--lg-light', `${lightDeg(rad).toFixed(1)}deg`); }

  _apply() {
    const p = this.params, s = this.el.style;
    s.setProperty('--lg-veil', p.veil);
    s.setProperty('--lg-spec', p.specular);
    s.setProperty('--lg-rim', `${p.rimWidth}px`);
    s.setProperty('--lg-shadow', p.shadow);
    s.setProperty('--lg-shadow-blur', `${p.shadowBlur}px`);
    s.setProperty('--lg-shadow-y', `${p.shadowOffset}px`);
    s.setProperty('--lg-inner', p.innerShadow);
    if (this.o.params && 'lightAngle' in this.o.params) this.setLight(p.lightAngle);
    if (p.variant === 1) this.el.dataset.lgVariant = 'clear'; else delete this.el.dataset.lgVariant;
    this._rebuild(true);
  }

  _rebuild(force) {
    if (this._destroyed) return;
    const el = this.el, p = this.params;
    const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
    if (!w || !h) return;
    if (!force && w === this._w && h === this._h) return;
    this._w = w; this._h = h;
    const frost = p.frost * p.frostMix * (p.variant === 1 ? 0.3 : 1);
    const tail = `saturate(${p.saturation}) brightness(${p.brightness})`;
    let bf;
    if (this.o.lens && p.refraction > 0) {
      const cs = getComputedStyle(el);
      const rr = cs.borderTopLeftRadius;
      const r = this.o.radius ?? (rr.endsWith('%') ? parseFloat(rr) / 100 * Math.min(w, h) : parseFloat(rr) || 0);
      // new id per build, old filter removed only after the new one is in use: no blank frame
      const id = `${this.id}-${++this._gen}`;
      const f = buildFilter(id, w, h, Math.min(r, w / 2, h / 2), p);
      ensureDefs().appendChild(f);
      const old = this.filter;
      this.filter = f;
      if (old) requestAnimationFrame(() => requestAnimationFrame(() => old.remove()));
      bf = `blur(${frost.toFixed(1)}px) url(#${id}) ${tail}`;
    } else {
      // fallback engines: frost a bit more since there is no lensing
      bf = `blur(${(frost * 1.6 + 2).toFixed(1)}px) ${tail}`;
    }
    el.style.backdropFilter = bf;
    el.style.webkitBackdropFilter = bf.replace(/url\([^)]*\)\s*/, '');
  }

  _updateTone(dt) {
    const L = typeof this.o.tone === 'function' ? this.o.tone() : sampleDomLuminance(this.el);
    if (L == null || Number.isNaN(L)) return false;
    const r = this.el.getBoundingClientRect();
    this.tracker.large = Math.min(r.width, r.height) > 150;
    const v = this.tracker.update(L, dt);
    const tone = this.tracker.target > 0.5 ? 'dark' : 'light';
    if (this.el.dataset.lgTone !== tone) this.el.dataset.lgTone = tone;
    return Math.abs(this.tracker.target - v) > 0.01;
  }

  _setInteractive(on) {
    const el = this.el;
    if (on && !this._down) this._bindPress();
    if (!on && this._down) {
      el.removeEventListener('pointerdown', this._down);
      el.removeEventListener('pointermove', this._move);
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.removeEventListener(ev, this._up);
      this._down = this._move = this._up = null;
      el.classList.remove('lg-interactive', 'lg-pressed');
    }
  }

  _bindPress() {
    const el = this.el;
    el.classList.add('lg-interactive');
    const pos = e => {
      const b = el.getBoundingClientRect();
      el.style.setProperty('--lg-px', `${e.clientX - b.left}px`);
      el.style.setProperty('--lg-py', `${e.clientY - b.top}px`);
    };
    this._down = e => { if (e.button > 0) return; pos(e); el.classList.add('lg-pressed'); };
    this._move = pos;
    this._up = () => el.classList.remove('lg-pressed');
    el.addEventListener('pointerdown', this._down);
    el.addEventListener('pointermove', this._move);
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(ev, this._up);
  }
}

/** Turn an element into glass over the live page. */
export function applyGlass(el, options) { return new CssGlass(el, options); }

/**
 * Apply glass to every element matching `selector`. Per-element options come from data
 * attributes: data-glass="clear|regular|thick|physical", data-glass-tone="auto|light|dark",
 * data-glass-static (not interactive). An element with a bad attribute is skipped with a warning.
 */
export function autoGlass(selector = '[data-glass]', root = document) {
  const out = [];
  for (const el of root.querySelectorAll(selector)) {
    try {
      out.push(applyGlass(el, { preset: el.dataset.glass || 'regular', tone: el.dataset.glassTone || 'auto', interactive: !('glassStatic' in el.dataset) }));
    } catch (err) { console.warn('[lensglass] autoGlass skipped', el, err.message); }
  }
  return out;
}

/**
 * Make CSS glass highlights follow the pointer (sets --lg-light on `root`; elements with their
 * own setLight() keep it). Returns a stop function that also removes the variable.
 */
export function followPointerLight(root = document.documentElement) {
  // with reduced motion the highlight stays put
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  const on = e => {
    const a = Math.atan2(e.clientY - innerHeight / 2 + innerHeight * 0.6, e.clientX - innerWidth / 2 + innerWidth * 0.6) + Math.PI;
    root.style.setProperty('--lg-light', `${lightDeg(a).toFixed(1)}deg`);
  };
  addEventListener('pointermove', on, { passive: true });
  return () => { removeEventListener('pointermove', on); root.style.removeProperty('--lg-light'); };
}
