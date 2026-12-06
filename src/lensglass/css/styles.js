// Base styles for both routes. Injected once into <head> on first use (see injectStyles).
// Everything is wrapped in :where() so your own styles always win.

export const STYLES = /* css */`
:where(.lg, .lg-bound) { --lg-fg: 0 0 0; }
/* Class specificity on purpose: resets such as \`button { color: inherit }\` must not win,
   or glyphs stay dark on dark glass. Your own class rules (loaded later) still override it. */
.lg, .lg-bound { color: rgb(var(--lg-fg)); }
:where(.lg) {
  --lg-veil: .18;
  --lg-veil-rgb: 244 244 247;
  --lg-spec: .9;
  --lg-rim: 1.5px;
  --lg-shadow: .16;
  --lg-shadow-blur: 26px;
  --lg-shadow-y: 5px;
  --lg-inner: .5;
  --lg-glow: 0;
  --lg-px: 50%;
  --lg-py: 50%;
  position: relative;
  isolation: isolate;
  background: rgb(var(--lg-veil-rgb) / var(--lg-veil));
  box-shadow:
    0 var(--lg-shadow-y) var(--lg-shadow-blur) rgb(0 0 0 / calc(var(--lg-shadow) * var(--lg-shadow-k, 1))),
    inset 0 0 calc(var(--lg-rim) * 10) rgb(0 0 0 / calc(var(--lg-inner) * .06 * var(--lg-shadow-k, 1)));
  transition: background-color .35s ease, color .25s ease, box-shadow .35s ease;
}
:where(.lg[data-lg-tone="dark"]) {
  --lg-fg: 255 255 255;
  --lg-veil-rgb: 22 22 26;
  --lg-shadow-k: .35;
}
:where(.lg[data-lg-variant="clear"]) { --lg-veil: .06; --lg-fg: 255 255 255; }
/* specular rim: bright where the edge faces the light, and on the opposite corner */
:where(.lg)::after {
  content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; z-index: 1;
  padding: var(--lg-rim);
  background: conic-gradient(from var(--lg-light, 315deg),
    rgb(255 255 255 / calc(var(--lg-spec) * 1)) 0deg,
    rgb(255 255 255 / calc(var(--lg-spec) * .22)) 55deg,
    rgb(255 255 255 / calc(var(--lg-spec) * .22)) 125deg,
    rgb(255 255 255 / calc(var(--lg-spec) * .6)) 180deg,
    rgb(255 255 255 / calc(var(--lg-spec) * .22)) 235deg,
    rgb(255 255 255 / calc(var(--lg-spec) * .22)) 305deg,
    rgb(255 255 255 / calc(var(--lg-spec) * 1)) 360deg);
  -webkit-mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
  mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
}
/* inner highlight + interaction glow */
:where(.lg)::before {
  content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; z-index: 0;
  background:
    radial-gradient(circle at var(--lg-px) var(--lg-py), rgb(255 255 255 / calc(.3 * var(--lg-glow))), transparent 70%),
    linear-gradient(rgb(var(--lg-fg) / var(--lg-hover, 0)), rgb(var(--lg-fg) / var(--lg-hover, 0))),
    linear-gradient(to bottom, rgb(255 255 255 / .12), transparent 40%);
  transition: opacity .3s ease;
}
:where(.lg > *) { position: relative; z-index: 2; }
:where(.lg-interactive) { transition: scale .5s cubic-bezier(.3, 1.7, .5, 1), background-color .35s ease, color .25s ease; }
:where(.lg-interactive:hover) { --lg-hover: .06; --lg-glow: .35; }
:where(.lg-interactive.lg-pressed) { scale: 1.06; --lg-glow: 1; transition: scale .25s cubic-bezier(.3, 1.4, .5, 1); }
/* dematerialized glass: the element's content stays, only the material goes */
.lg.lg-hidden { background: transparent !important; box-shadow: none !important; -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }
.lg.lg-hidden::before, .lg.lg-hidden::after { opacity: 0; }
:where(.lg)::after { transition: opacity .3s ease; }
@media (prefers-reduced-transparency: reduce) {
  :where(.lg) { --lg-veil: .82 !important; }
}
@media (prefers-contrast: more) {
  :where(.lg) { outline: 1px solid rgb(var(--lg-fg) / .6); outline-offset: -1px; }
}
`;

const injected = new WeakSet();
/** Add the base styles to a document once (each document / iframe gets its own copy). */
export function injectStyles(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || injected.has(doc)) return;
  injected.add(doc);
  if (doc.getElementById('lensglass-styles')) return;
  const s = doc.createElement('style');
  s.id = 'lensglass-styles';
  s.textContent = STYLES;
  (doc.head || doc.documentElement).prepend(s);
}
