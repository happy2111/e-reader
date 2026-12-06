// WebGPU glass renderer (lensing, dispersion, frost, adaptive veil, specular, shadow, merging).
// Draws a backdrop (any canvas / image / video) and up to MAX_SHAPES glass shapes on top,
// merged with a smooth-min union. See docs/RESEARCH.md for the layer model.

export const MAX_SHAPES = 32;
const GLOBAL_FLOATS = 32;          // 8 vec4
const SHAPE_FLOATS = 16;           // 4 vec4
const UNIFORM_FLOATS = GLOBAL_FLOATS + MAX_SHAPES * SHAPE_FLOATS;

export { DEFAULTS } from '../core/params.js';

const WGSL = /* wgsl */`
struct Shape {
  rect   : vec4f,  // center.xy, half.xy (device px)
  p1     : vec4f,  // radius, press, dark, appear
  tint   : vec4f,  // rgb, amount
  p3     : vec4f,  // pointer.xy, stretch.xy
};
struct U {
  g0 : vec4f, // res.xy, time, count
  g1 : vec4f, // light.xy, refraction, bezel
  g2 : vec4f, // thickness, ior, dispersion, frostMix
  g3 : vec4f, // profile, cornerN, merge, specular
  g4 : vec4f, // shadow, shadowBlur, shadowOffset, saturation
  g5 : vec4f, // veil, variant, innerShadow, lensSign
  g6 : vec4f, // dpr, debug, rimWidth, brightness
  g7 : vec4f, // depth, sizeScaling, -, -
  shapes : array<Shape, ${MAX_SHAPES}>,
};

@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var bgTex : texture_2d<f32>;
@group(0) @binding(3) var blurTex : texture_2d<f32>;

struct VSOut { @builtin(position) pos : vec4f, @location(0) uv : vec2f };

@vertex fn vs(@builtin(vertex_index) i : u32) -> VSOut {
  var p = array<vec2f, 3>(vec2f(-1., -1.), vec2f(3., -1.), vec2f(-1., 3.));
  var o : VSOut;
  o.pos = vec4f(p[i], 0., 1.);
  o.uv = vec2f(p[i].x * .5 + .5, .5 - p[i].y * .5);
  return o;
}

// rounded box with superellipse corners; n = 2 is a classic rounded rect
fn sdBox(p : vec2f, h : vec2f, r0 : f32, n : f32) -> f32 {
  let r = min(r0, min(h.x, h.y));
  let q = abs(p) - h + vec2f(r);
  let m = max(q, vec2f(0.));
  let c = pow(pow(m.x, n) + pow(m.y, n), 1. / n);
  return c + min(max(q.x, q.y), 0.) - r;
}

fn smin(a : f32, b : f32, k : f32) -> f32 {
  let kk = max(k, 1e-4);
  let h = max(kk - abs(a - b), 0.) / kk;
  return min(a, b) - h * h * kk * .25;
}

fn shapeDist(i : i32, p : vec2f) -> f32 {
  let s = u.shapes[i];
  return sdBox(p - s.rect.xy, s.rect.zw, s.p1.x, u.g3.y);
}

fn field(p : vec2f) -> f32 {
  let n = i32(u.g0.w);
  var d = 1e5;
  for (var i = 0; i < n; i++) {
    if (u.shapes[i].p1.w <= 0.001) { continue; }
    d = smin(d, shapeDist(i, p), u.g3.z);
  }
  return d;
}

fn profile(t : f32, p : f32) -> f32 {
  return pow(1. - pow(1. - clamp(t, 0., 1.), p), 1. / p);
}

fn luma(c : vec3f) -> f32 { return dot(c, vec3f(.2126, .7152, .0722)); }

fn sampleBg(uv : vec2f, frost : f32) -> vec3f {
  let sharp = textureSampleLevel(bgTex, samp, uv, 0.).rgb;
  let soft = textureSampleLevel(blurTex, samp, uv, 0.).rgb;
  return mix(sharp, soft, frost);
}

@fragment fn fs(in : VSOut) -> @location(0) vec4f {
  let res = u.g0.xy;
  let dpr = u.g6.x;
  let p = in.uv * res;
  let n = i32(u.g0.w);

  let d = field(p);
  let bgSharp = textureSampleLevel(bgTex, samp, in.uv, 0.).rgb;
  // early out: far from every shape and its shadow
  if (d > (u.g4.y * 2.5 + u.g4.z * 2.) * dpr + 8. && u.g6.y < .5) { return vec4f(bgSharp, 1.); }

  // ---- per-pixel blend of per-shape attributes (weights follow the smooth union)
  var wSum = 0.;
  var press = 0.; var dark = 0.; var appear = 0.; var tint = vec4f(0.);
  var ptr = vec2f(0.); var minHalf = 0.; var radiusPtr = 0.;
  for (var i = 0; i < n; i++) {
    let s = u.shapes[i];
    if (s.p1.w <= 0.001) { continue; }
    let di = shapeDist(i, p);
    let w = exp(-max(di, 0.) / (u.g3.z * .5 + 2. * dpr)) * s.p1.w + 1e-6;
    wSum += w;
    press += s.p1.y * w; dark += s.p1.z * w; appear += s.p1.w * w;
    tint += s.tint * w; ptr += s.p3.xy * w;
    minHalf += min(s.rect.z, s.rect.w) * w;
    radiusPtr += max(s.rect.z, s.rect.w) * w;
  }
  if (wSum > 0.) {
    press /= wSum; dark /= wSum; appear /= wSum; tint /= wSum; ptr /= wSum;
    minHalf /= wSum; radiusPtr /= wSum;
  }
  appear = clamp(appear, 0., 1.);

  // size-dependent thickness: larger glass is thicker, scatters more, casts deeper shadow
  let size = smoothstep(18. * dpr, 220. * dpr, minHalf) * u.g7.y;
  let bezel = u.g1.w * dpr * (1. + .7 * size);
  let thick = u.g2.x * dpr * (1. + 1.2 * size) * appear;
  let depth = u.g7.x * dpr;

  // ---- 1. shadow: soft, wide; strong on light content, nearly gone on dark content.
  // The glass is translucent, so the shadow it casts is also seen (weaker) through its body.
  var col = bgSharp;
  let shadowStr = u.g4.x * (1. + .6 * size) * appear;
  let lightness = smoothstep(.05, .85, luma(bgSharp));
  var bodyShade = 1.;
  if (shadowStr > 0.) {
    let ds = field(p - vec2f(0., u.g4.z * dpr * (1. + .5 * size)));
    let blur = max(u.g4.y * dpr * (1. + .6 * size), 1.);
    let x = max(ds + blur * .15, 0.) / blur;
    let sh = exp(-x * x * 2.5);
    col *= 1. - sh * shadowStr * (.2 + .8 * lightness) * step(0., d);
    bodyShade = 1. - shadowStr * .22 * (.2 + .8 * lightness);
  }

  // ---- edge normal (2-D) from the field
  let e = 1.0;
  let grad = vec2f(field(p + vec2f(e, 0.)) - field(p - vec2f(e, 0.)),
                   field(p + vec2f(0., e)) - field(p - vec2f(0., e))) / (2. * e);
  let gl = length(grad);
  let n2 = select(vec2f(0., -1.), grad / gl, gl > 1e-5);   // outward

  // ---- height field & 3-D normal
  let t = clamp(-d / bezel, 0., 1.);
  let pe = u.g3.x;
  let h = profile(t, pe);
  let et = .002;
  let dh = (profile(t + et, pe) - profile(max(t - et, 0.), pe)) / (t + et - max(t - et, 0.));
  let slope = select(min(dh * thick / bezel, 12.), 0., t >= 1.);   // flat top: no bending
  let N = normalize(vec3f(n2 * slope, 1.));

  // ---- 2. refraction
  let ior = u.g2.y;
  let R = refract(vec3f(0., 0., -1.), N, 1. / ior);
  let travel = h * thick + depth;
  let offset = R.xy / max(-R.z, .05) * travel * u.g1.z * u.g5.w;
  // lensSign = -1 → offset points outward (wraps surrounding content into the rim)

  // ---- 4. frost amount (regular glass scatters, clear barely)
  let clear = u.g5.y;
  let frost = clamp(u.g2.w * mix(1., .08, clear) * (.8 + .4 * size) * appear, 0., 1.);

  // ---- 3. dispersion
  let disp = u.g2.z * (1. - t);
  let o = offset / res;
  var glass = vec3f(
    sampleBg(in.uv + o * (1. + disp * .5), frost).r,
    sampleBg(in.uv + o, frost).g,
    sampleBg(in.uv + o * (1. - disp * .5), frost).b);

  // ---- 5. vibrancy + tint
  let L = luma(glass);
  glass = mix(vec3f(L), glass, u.g4.w);
  glass *= u.g6.w;
  if (tint.a > 0.) {
    // tint keeps luminance structure: coloured glass, not a flat overlay
    let tinted = tint.rgb * (.35 + 1.1 * L);
    glass = mix(glass, tinted, tint.a * .85);
  }

  // ---- 6. adaptive veil (light glass on light content, dark glass on dark)
  let veil = u.g5.x * appear;
  // light glass is a very light grey (it reads slightly darker than a white page)
  let veilCol = mix(vec3f(.955, .955, .965), vec3f(.07, .07, .09), dark);
  let veilAmt = mix(veil, veil * .35, clear);
  glass = mix(glass, veilCol, veilAmt);
  // clear glass: dimming layer over bright content to protect glyphs
  glass *= 1. - clear * .22 * smoothstep(.55, .95, L) * appear;

  // ---- 8. inner shading (thickness)
  let bezelBand = 1. - t;
  glass *= bodyShade;
  glass *= 1. - u.g5.z * pow(bezelBand, 3.) * (1. - dark) * .3 * appear;
  let fres = pow(1. - N.z, 1.5);
  glass += vec3f(fres * .25 * appear * (.4 + .6 * (1. - clear * .5)));

  // ---- 7. specular rim
  let light = normalize(u.g1.xy);
  let ld = dot(n2, light);
  let lit = pow(abs(ld), 2.5);                                  // both opposing corners
  let lead = select(.55, 1., ld > 0.);                         // primary side brighter
  let rimW = u.g6.z * dpr;
  let rim = 1. - smoothstep(0., rimW, -d);
  let rimSoft = 1. - smoothstep(0., rimW * 6., -d);
  let spec = u.g3.w * appear * (rim * (.35 + .65 * lit * lead) + rimSoft * lit * lead * .22);
  glass += vec3f(spec);
  // faint grey hairline on the unlit part of the edge defines the shape on light content
  glass *= 1. - u.g5.z * .16 * rim * (1. - lit) * (1. - dark) * appear;

  // ---- 9. interaction illumination
  if (press > .001) {
    let dp = length(p - ptr) / max(radiusPtr * 1.6, 1.);
    glass += vec3f(press * .28 * exp(-dp * dp * 3.)) ;
    glass += vec3f(press * .12 * rimSoft);
  }

  // ---- composite with anti-aliased coverage
  let cov = clamp(.5 - d / dpr, 0., 1.);
  var outc = mix(col, glass, cov);

  // debug views
  let dbg = i32(u.g6.y);
  if (dbg == 1) { outc = vec3f(.5 + .5 * sin(d / dpr * .4)) * select(vec3f(1., .6, .4), vec3f(.4, .6, 1.), d < 0.); }
  if (dbg == 2) { outc = mix(col * .2, N * .5 + .5, cov); }
  if (dbg == 3) { outc = mix(col * .2, vec3f(.5 + offset / (40. * dpr), .5), cov); }
  if (dbg == 4) { outc = mix(col * .2, vec3f(h), cov); }

  return vec4f(clamp(outc, vec3f(0.), vec3f(1.)), 1.);
}
`;

const BLUR_WGSL = /* wgsl */`
struct B { dir : vec2f, sigma : f32, pad : f32 };
@group(0) @binding(0) var<uniform> b : B;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var src : texture_2d<f32>;
struct VSOut { @builtin(position) pos : vec4f, @location(0) uv : vec2f };
@vertex fn vs(@builtin(vertex_index) i : u32) -> VSOut {
  var p = array<vec2f, 3>(vec2f(-1., -1.), vec2f(3., -1.), vec2f(-1., 3.));
  var o : VSOut;
  o.pos = vec4f(p[i], 0., 1.);
  o.uv = vec2f(p[i].x * .5 + .5, .5 - p[i].y * .5);
  return o;
}
@fragment fn fs(in : VSOut) -> @location(0) vec4f {
  let texel = 1. / vec2f(textureDimensions(src));
  let s = max(b.sigma, .001);
  var acc = vec4f(0.); var wsum = 0.;
  for (var i = -8; i <= 8; i++) {
    let x = f32(i) * s / 3.;
    let w = exp(-(x * x) / (2. * s * s));
    acc += textureSampleLevel(src, samp, in.uv + b.dir * texel * x, 0.) * w;
    wsum += w;
  }
  return acc / wsum;
}
`;

export class GlassRenderer {
  static async create(canvas) {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter');
    const device = await adapter.requestDevice();
    return new GlassRenderer(canvas, device);
  }

  constructor(canvas, device) {
    this.canvas = canvas;
    this.device = device;
    this.ctx = canvas.getContext('webgpu');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device, format: this.format, alphaMode: 'opaque' });
    this.uniformData = new Float32Array(UNIFORM_FLOATS);
    this.uniformBuf = device.createBuffer({ size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.blurUni = [0, 1].map(() => device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'mirror-repeat', addressModeV: 'mirror-repeat' });

    const mod = device.createShaderModule({ code: WGSL });
    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    const bmod = device.createShaderModule({ code: BLUR_WGSL });
    this.blurPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: bmod, entryPoint: 'vs' },
      fragment: { module: bmod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
    this.width = 0; this.height = 0;
    this.lost = false;
    device.lost.then(info => { this.lost = true; this.onLost?.(info); });
  }

  destroy() {
    for (const t of [this.bgTex, this.blurA, this.blurB]) t?.destroy();
    this.uniformBuf.destroy(); this.blurUni.forEach(b => b.destroy());
    this.ctx.unconfigure?.();
    this.device.destroy();
  }

  static get supported() { return typeof navigator !== 'undefined' && !!navigator.gpu; }

  _ensureTextures(w, h) {
    if (this.bgTex && w === this.width && h === this.height) return;
    this.width = w; this.height = h;
    const d = this.device;
    for (const t of [this.bgTex, this.blurA, this.blurB]) t?.destroy();
    this.bgTex = d.createTexture({ size: [w, h], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    const bw = Math.max(1, Math.ceil(w / 4)), bh = Math.max(1, Math.ceil(h / 4));
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    this.blurA = d.createTexture({ size: [bw, bh], format: 'rgba8unorm', usage });
    this.blurB = d.createTexture({ size: [bw, bh], format: 'rgba8unorm', usage });
    const bgl = this.blurPipeline.getBindGroupLayout(0);
    this.blurBG = [
      d.createBindGroup({ layout: bgl, entries: [
        { binding: 0, resource: { buffer: this.blurUni[0] } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.bgTex.createView() }] }),
      d.createBindGroup({ layout: bgl, entries: [
        { binding: 0, resource: { buffer: this.blurUni[1] } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.blurA.createView() }] }),
    ];
    this.mainBG = d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.uniformBuf } },
      { binding: 1, resource: this.sampler },
      { binding: 2, resource: this.bgTex.createView() },
      { binding: 3, resource: this.blurB.createView() }] });
  }

  /** Upload the backdrop. source: canvas / ImageBitmap / video, same size as the canvas. */
  setBackdrop(source) {
    if (this.lost) return;
    const w = this.canvas.width, h = this.canvas.height;
    if (!w || !h) return;
    this._ensureTextures(w, h);
    this.device.queue.copyExternalImageToTexture({ source }, { texture: this.bgTex }, [w, h]);
  }

  /**
   * @param {object} p   parameters (see DEFAULTS)
   * @param {Array} shapes [{x,y,w,h (CSS px, top-left), radius, press, dark, appear, tint:[r,g,b,a], px,py}]
   */
  render(p, shapes, time, dpr) {
    if (this.lost) return;
    const U = this.uniformData;
    const w = this.canvas.width, h = this.canvas.height;
    if (!w || !h) return;
    this._ensureTextures(w, h);
    const count = Math.min(shapes.length, MAX_SHAPES);
    const la = p.lightAngle;
    U.set([w, h, time, count,
      Math.cos(la), Math.sin(la), p.refraction, p.bezel,
      p.thickness, p.ior, p.dispersion, p.frostMix,
      p.profile, p.cornerN, p.merge * dpr, p.specular,
      p.shadow, p.shadowBlur, p.shadowOffset, p.saturation,
      p.veil, p.variant, p.innerShadow, p.lensSign,
      dpr, p.debug, p.rimWidth, p.brightness,
      p.depth, p.sizeScaling, 0, 0], 0);
    for (let i = 0; i < MAX_SHAPES; i++) {
      const o = GLOBAL_FLOATS + i * SHAPE_FLOATS;
      const s = shapes[i];
      if (!s || i >= count) { U.fill(0, o, o + SHAPE_FLOATS); continue; }
      const t = s.tint || [0, 0, 0, 0];
      U.set([
        (s.x + s.w / 2) * dpr, (s.y + s.h / 2) * dpr, (s.w / 2) * dpr, (s.h / 2) * dpr,
        Math.min(s.radius ?? 9999, s.w / 2, s.h / 2) * dpr, s.press || 0, s.dark || 0, s.appear ?? 1,
        t[0], t[1], t[2], t[3],
        (s.px ?? 0) * dpr, (s.py ?? 0) * dpr, 0, 0], o);
    }
    const d = this.device;
    d.queue.writeBuffer(this.uniformBuf, 0, U);
    // pass 1 reads the full-res backdrop, pass 2 the quarter-res result
    const sigma = Math.max(0.6, p.frost * dpr);
    d.queue.writeBuffer(this.blurUni[0], 0, new Float32Array([1, 0, sigma, 0]));
    d.queue.writeBuffer(this.blurUni[1], 0, new Float32Array([0, 1, Math.max(0.7, sigma / 4), 0]));

    const enc = d.createCommandEncoder();
    const blurPass = (target, bg) => {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
      pass.setPipeline(this.blurPipeline); pass.setBindGroup(0, bg); pass.draw(3); pass.end();
    };
    blurPass(this.blurA, this.blurBG[0]);
    blurPass(this.blurB, this.blurBG[1]);
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, this.mainBG); pass.draw(3); pass.end();
    d.queue.submit([enc.finish()]);
  }
}
