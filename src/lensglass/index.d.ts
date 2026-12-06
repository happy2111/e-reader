// Type definitions for @mohirlab/lensglass 0.1

export interface GlassParams {
  refraction: number; bezel: number; thickness: number; depth: number; ior: number; profile: number;
  lensSign: -1 | 1 | number; dispersion: number; frost: number; frostMix: number; saturation: number;
  brightness: number; veil: number; specular: number; rimWidth: number; innerShadow: number;
  shadow: number; shadowBlur: number; shadowOffset: number; cornerN: number; merge: number;
  sizeScaling: number; variant: 0 | 1; lightAngle: number; debug: 0 | 1 | 2 | 3 | 4;
}
export type PresetName = 'regular' | 'clear' | 'thick' | 'physical' | 'reducedTransparency';
export type Preset = PresetName | Partial<GlassParams>;

export const DEFAULTS: Readonly<GlassParams>;
export const PRESETS: Readonly<Record<PresetName, Partial<GlassParams>>>;
export function resolveParams(preset?: Preset, overrides?: Partial<GlassParams>): GlassParams;

// ---------------------------------------------------------------- GPU route
export type BackdropDraw = (ctx: CanvasRenderingContext2D, width: number, height: number, time: number) => void;
export type BackdropSource = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | ImageBitmap | OffscreenCanvas | string | BackdropDraw;
export type LightMode = 'pointer' | 'auto' | 'device' | number;

export interface GlassLayerOptions {
  /** Element the glass canvas fills; it becomes the backdrop area. */
  container: HTMLElement;
  backdrop?: BackdropSource;
  /** Re-upload the backdrop every frame (default: true for video, canvas and draw functions). */
  animated?: boolean;
  fit?: 'cover' | 'contain' | 'fill';
  preset?: Preset;
  params?: Partial<GlassParams>;
  light?: LightMode;
  /** Flip light/dark glass with the backdrop (default true). */
  adaptive?: boolean;
  maxDpr?: number;
  /** Without WebGPU: 'css' (default) returns a CssGlassLayer, 'none' throws. */
  fallback?: 'css' | 'none';
}
export interface BindOptions {
  radius?: number;
  tint?: [number, number, number, number];
  interactive?: boolean;
  pressScale?: number;
  /** Mouse hover lights the glass this much (0..1, default 0.25). */
  hoverGlow?: number;
  /** Start dematerialized; call show() to bring the glass in. */
  hidden?: boolean;
}
export interface BoundGlass {
  element: HTMLElement;
  update(o: BindOptions): void;
  show(): void;
  hide(): void;
  unbind(): void;
}
export interface ShapeOptions { x: number; y: number; w: number; h: number; radius?: number; tint?: [number, number, number, number]; appear?: number; onTone?: (dark: number) => void; }
export interface GlassShape {
  set(r: Partial<Omit<ShapeOptions, 'tint' | 'appear' | 'onTone'>>): void;
  morphTo(r: Partial<Omit<ShapeOptions, 'tint' | 'appear' | 'onTone'>>): void;
  press(v?: number, x?: number, y?: number): void;
  show(): void;
  hide(): void;
  readonly tone: number;
  remove(): void;
}
interface LayerApi {
  readonly mode: 'gpu' | 'css';
  readonly container: HTMLElement;
  params: GlassParams;
  bind(el: HTMLElement, o?: BindOptions): BoundGlass;
  add(o: ShapeOptions): GlassShape;
  setParams(p: Partial<GlassParams>): void;
  setPreset(preset: Preset, overrides?: Partial<GlassParams>): void;
  setLight(mode: LightMode): void;
  setBackdrop(src: BackdropSource | null, o?: { animated?: boolean }): void;
  refresh(): void;
  destroy(): void;
}
export class GlassLayer implements LayerApi {
  /** Prefer `GlassLayer.create()`: it sets up WebGPU and falls back to the CSS route. */
  static create(o: GlassLayerOptions): Promise<GlassLayer | CssGlassLayer>;
  private constructor(o: GlassLayerOptions);
  readonly mode: 'gpu';
  readonly container: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  params: GlassParams;
  bind(el: HTMLElement, o?: BindOptions): BoundGlass;
  add(o: ShapeOptions): GlassShape;
  setParams(p: Partial<GlassParams>): void;
  setPreset(preset: Preset, overrides?: Partial<GlassParams>): void;
  setLight(mode: LightMode): void;
  setBackdrop(src: BackdropSource | null, o?: { animated?: boolean }): void;
  refresh(): void;
  destroy(): void;
}
export class CssGlassLayer implements LayerApi {
  constructor(o: GlassLayerOptions);
  readonly mode: 'css';
  readonly container: HTMLElement;
  params: GlassParams;
  bind(el: HTMLElement, o?: BindOptions): BoundGlass;
  /** Free-standing shapes need WebGPU; returns a no-op handle. */
  add(o: ShapeOptions): GlassShape;
  setParams(p: Partial<GlassParams>): void;
  setPreset(preset: Preset, overrides?: Partial<GlassParams>): void;
  setLight(mode: LightMode): void;
  setBackdrop(src: BackdropSource | null, o?: { animated?: boolean }): void;
  refresh(): void;
  destroy(): void;
}

export const MAX_SHAPES: number;
export interface RenderShape { x: number; y: number; w: number; h: number; radius?: number; press?: number; dark?: number; appear?: number; tint?: [number, number, number, number]; px?: number; py?: number; }
/** Low-level renderer: you own the backdrop texture and the frame loop. */
export class GlassRenderer {
  static readonly supported: boolean;
  static create(canvas: HTMLCanvasElement): Promise<GlassRenderer>;
  readonly canvas: HTMLCanvasElement;
  readonly device: GPUDevice;
  onLost?: (info: GPUDeviceLostInfo) => void;
  setBackdrop(source: HTMLCanvasElement | HTMLImageElement | HTMLVideoElement | ImageBitmap | OffscreenCanvas): void;
  render(params: GlassParams, shapes: RenderShape[], time: number, dpr: number): void;
  destroy(): void;
}

// ---------------------------------------------------------------- CSS route
export type Tone = 'auto' | 'light' | 'dark' | (() => number | null);
export interface CssGlassOptions {
  preset?: Preset;
  params?: Partial<GlassParams>;
  /** auto = sample the page behind the element. A function returns background luminance 0..1. */
  tone?: Tone;
  interactive?: boolean;
  radius?: number;
  /** Force the SVG lensing on/off (default: on in Chromium). */
  lens?: boolean;
  /** Start dematerialized: the element's content stays visible, only the glass is off. */
  hidden?: boolean;
}
export interface CssGlassUpdate extends CssGlassOptions {
  /** Make `params` the complete set of overrides instead of merging them. */
  replace?: boolean;
}
export class CssGlass {
  constructor(el: HTMLElement, o?: CssGlassOptions);
  readonly el: HTMLElement;
  params: GlassParams;
  update(o: CssGlassUpdate): void;
  /** Dematerialize / materialize the glass; content stays visible. */
  setHidden(hidden: boolean): void;
  setLight(radians: number): void;
  destroy(): void;
}
export function applyGlass(el: HTMLElement, o?: CssGlassOptions): CssGlass;
export function autoGlass(selector?: string, root?: ParentNode): CssGlass[];
export function followPointerLight(root?: HTMLElement): () => void;
export function sampleDomLuminance(el: HTMLElement): number | null;
export const supportsSvgBackdrop: boolean;
export const STYLES: string;
export function injectStyles(doc?: Document): void;

// ---------------------------------------------------------------- math
export function sdRoundBox(px: number, py: number, hw: number, hh: number, r: number, n?: number): number;
export function profile(t: number, p: number): number;
export function sizeFactor(minHalf: number, scaling?: number): number;
export function lensOffset(d: number, gx: number, gy: number, p: GlassParams, size?: number): [number, number];
export function bakeDisplacement(w: number, h: number, radius: number, p: GlassParams, res?: number): { width: number; height: number; data: Uint8ClampedArray; scale: number; maxOffset: number };
export class ToneTracker { constructor(o?: { large?: boolean; initial?: number }); large: boolean; target: number; value: number; update(L: number, dt: number): number; }
export class Spring { constructor(x?: number, k?: number, c?: number); x: number; v: number; t: number; step(dt: number): number; readonly settled: boolean; }

export const VERSION: string;
