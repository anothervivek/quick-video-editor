// Single source of truth for the vignette shape. The WebGL preview shader
// mirrors this formula, and the exporter uses it to render a mask image,
// so preview and export match pixel for pixel.

/** @param {number} e0 @param {number} e1 @param {number} x */
function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Vignette multiplier at normalized coords u,v (0..1, pixel centers).
 * @param {number} u @param {number} v
 * @param {number} amount 0..1 @param {number} size 0..1
 */
export function vignetteAt(u, v, amount, size) {
  const dx = (u - 0.5) * 2;
  const dy = (v - 0.5) * 2;
  const r = Math.sqrt(dx * dx + dy * dy);
  const inner = 1.1 + (0.2 - 1.1) * size;
  return 1 - amount * smoothstep(inner, inner + 0.9, r);
}

export const VIGNETTE_GLSL = /* glsl */ `
float vignetteAt(vec2 uv, float amount, float size) {
  vec2 d = (uv - 0.5) * 2.0;
  float inner = mix(1.1, 0.2, size);
  return 1.0 - amount * smoothstep(inner, inner + 0.9, length(d));
}`;
