// Shared parameter set for every rendering route (WebGPU and CSS/SVG).
// Lengths are CSS pixels.

export const DEFAULTS = Object.freeze({
  refraction: 1.0,      // scales the lens offset
  bezel: 26,            // width of the curved rim
  thickness: 24,        // height of the glass dome
  depth: 10,            // extra distance between the glass bottom and the backdrop
  ior: 1.5,             // index of refraction
  profile: 2.2,         // squircle exponent of the bezel profile (higher = steeper rim)
  lensSign: -1,         // -1 wraps surrounding content into the rim (iOS look), +1 physical/inward
  dispersion: 0.35,     // chromatic fringing on the rim
  frost: 3,             // blur radius
  frostMix: 1.0,        // 0..1 how much of the blur shows
  saturation: 1.35,     // vibrancy carried through the glass
  brightness: 1.0,
  veil: 0.18,           // adaptive light/dark fill opacity
  specular: 0.9,        // rim highlight strength
  rimWidth: 1.6,
  innerShadow: 0.5,     // bezel shading + edge hairline on light content
  shadow: 0.16,
  shadowBlur: 26,
  shadowOffset: 5,
  cornerN: 2.6,         // 2 = circular corners, >2 = continuous (superellipse) corners
  merge: 14,            // smooth-union radius, like GlassEffectContainer(spacing:)
  sizeScaling: 1.0,     // larger shapes get thicker, more refractive, softer
  variant: 0,           // 0 regular, 1 clear
  lightAngle: -2.3,     // radians, screen space (y down); -2.3 ≈ light from the top-left
  debug: 0,             // 0 off, 1 sdf, 2 normals, 3 refraction offset, 4 height
});

export const PRESETS = Object.freeze({
  regular: {},
  clear: { variant: 1, frost: 1.5, frostMix: 0.3, veil: 0.1, saturation: 1.15, specular: 1.1, shadow: 0.12 },
  thick: { bezel: 40, thickness: 36, depth: 14, dispersion: 0.7, refraction: 1.2 },
  physical: { lensSign: 1, refraction: 1.3 },
  // accessibility: Reduce Transparency → frostier, more opaque
  reducedTransparency: { frost: 14, frostMix: 1, veil: 0.55, refraction: 0.6, dispersion: 0 },
});

/** Merge DEFAULTS ← preset ← overrides. `preset` may be a name or a partial object. */
export function resolveParams(preset = 'regular', overrides = {}) {
  const p = typeof preset === 'string' ? PRESETS[preset] : preset;
  if (typeof preset === 'string' && !p) throw new Error(`Unknown glass preset "${preset}"`);
  return { ...DEFAULTS, ...p, ...overrides };
}
