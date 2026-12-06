// lensglass — Apple-style liquid glass for the web.
// GPU route (WebGPU): GlassLayer / GlassRenderer — full lensing, dispersion, merging, adaptivity.
// CSS route (live DOM): applyGlass / autoGlass — SVG lensing in Chromium, blur fallback elsewhere.

export { GlassLayer } from './gpu/glass-layer.js';
export { GlassRenderer, MAX_SHAPES } from './gpu/renderer.js';
export { applyGlass, autoGlass, CssGlass, followPointerLight, sampleDomLuminance, supportsSvgBackdrop } from './css/glass-css.js';
export { CssGlassLayer } from './css/css-layer.js';
export { injectStyles, STYLES } from './css/styles.js';
export { DEFAULTS, PRESETS, resolveParams } from './core/params.js';
export { bakeDisplacement, lensOffset, profile, sdRoundBox, sizeFactor, ToneTracker, Spring } from './core/math.js';

export const VERSION = '0.1.0';   // keep in sync with package.json (checked by scripts/check-dist.mjs and the tests)
