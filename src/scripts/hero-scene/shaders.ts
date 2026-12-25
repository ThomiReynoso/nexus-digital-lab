import { FIGURE_KIND } from './figures.ts';
import { KIND } from './layout.ts';

// Positions are viewport fractions with y down. Distances, including grid offsets,
// are in height units: x fractions are multiplied by uAspect to get them.
export const vertex = /* glsl */ `#version 300 es

in vec3 position; // x, y, depth. For the figures: offset from the focus and point diameter
in vec4 seed;
in float kind;
in float crest; // distance below the dune crest, in viewport fractions. See figures.ts for the rest

uniform float uTime;
uniform float uAspect;
uniform float uPointScale;
uniform float uHeight; // of the canvas, in its own pixels
uniform vec2 uFocus;
uniform vec2 uStream[4];
uniform highp sampler2D uGrid;

out vec3 vColor;
out float vAlpha;

const float TAU = 6.28318530718;
const float GLOW_RADIUS = 0.62;
const float FOCUS_LIGHT_RADIUS = 0.59;

const vec3 LILAC_DEEP = vec3(123.0, 107.0, 176.0) / 255.0; // #7B6BB0
const vec3 LILAC = vec3(184.0, 169.0, 217.0) / 255.0; // #B8A9D9
const vec3 GREEN_LIGHT = vec3(184.0, 232.0, 174.0) / 255.0; // #B8E8AE
const vec3 FIGURE = vec3(5.0) / 255.0; // #050505
const vec3 GREEN = vec3(111.0, 207.0, 90.0) / 255.0; // #6FCF5A

// An extra random value in [0, 1), independent enough from the seed it comes from.
float hash(float salt) {
  return fract(sin(dot(seed, vec4(12.9898, 78.233, 37.719, 4.581)) + salt) * 43758.5453);
}

// Raises saturation at the same hue. Tiny dim points on black look grey without it.
vec3 vivid(vec3 color, float amount) {
  return max(mix(vec3(dot(color, vec3(0.299, 0.587, 0.114))), color, amount), 0.0);
}

void main() {
  float depth = position.z;
  vec2 toUnits = vec2(uAspect, 1.0);
  vec2 point = position.xy;
  float size = mix(1.2, 2.4, 0.3 * depth + 0.7 * hash(2.0));
  bool isStar = false;
  bool isFigure = kind > ${KIND.star}.5;
  // Narrows the light and the stream on portrait screens, where the height is much larger.
  float fit = min(1.0, uAspect * 1.4);

  if (kind < ${KIND.dune}.5) {
    point.y += 0.006 * sin(uTime * 0.6 + position.x * 9.0 + depth * TAU);
    float nearFocus = 1.0 - smoothstep(0.0, FOCUS_LIGHT_RADIUS * fit, distance(point * toUnits, uFocus * toUnits));
    nearFocus *= nearFocus;
    // A thin bright crest over a slope that sinks into the dark before the next dune.
    float crestLight = exp(-crest / 0.025);
    float slopeLight = exp(-crest / 0.16);
    float sparkle = pow(seed.x, 6.0);
    vColor = mix(vivid(mix(LILAC_DEEP, LILAC, 0.35), 1.7), vivid(LILAC, 1.5), clamp(0.9 * crestLight + sparkle, 0.0, 1.0));
    vColor = mix(vColor, mix(GREEN_LIGHT, vec3(1.0), 0.65), nearFocus);
    // The back dune is the tallest shape, so it gets more light than the front one.
    vAlpha = (0.14 + 0.7 * slopeLight + 0.4 * crestLight) * mix(0.45, 1.0, seed.y) * mix(1.5, 0.75, depth)
      + 0.3 * sparkle + 0.4 * nearFocus;
  } else if (kind < ${KIND.stream}.5) {
    float cycle = fract(seed.x + uTime * 0.03);
    // Points speed up as they fall, which also keeps the narrow end from filling up.
    float t = pow(cycle, 1.3);
    float u = 1.0 - t;
    point = u * u * u * uStream[0] + 3.0 * u * u * t * uStream[1]
      + 3.0 * u * t * t * uStream[2] + t * t * t * uStream[3];
    vec2 tangent = 3.0 * (u * u * (uStream[1] - uStream[0])
      + 2.0 * u * t * (uStream[2] - uStream[1])
      + t * t * (uStream[3] - uStream[2])) * toUnits;
    vec2 normal = normalize(vec2(-tangent.y, tangent.x));
    float spread = 0.17 * pow(u, 0.95) + 0.006;
    // Sum of two uniforms, denser in the middle, with a few points flung out as dust.
    float dust = hash(3.0);
    float across = (seed.y + seed.z - 1.0) * (0.7 + 1.3 * dust * dust * dust);
    point += normal * across * spread * fit / toUnits;
    vColor = mix(vivid(LILAC_DEEP, 1.4), vivid(LILAC, 1.5), clamp(0.9 * t + 0.5 * seed.w * seed.w, 0.0, 1.0));
    vColor = mix(vColor, vec3(1.0), 0.85 * smoothstep(0.6, 1.0, t));
    vAlpha = smoothstep(0.0, 0.08, cycle) * (1.0 - smoothstep(0.96, 1.0, t))
      * mix(mix(0.3, 0.6, t), 1.0, seed.w) * (1.0 - 0.45 * abs(across));
    size *= mix(1.25, 0.8, t);
  } else if (kind < ${KIND.glow}.5) {
    float angle = seed.x * TAU;
    float radius = pow(seed.y, 1.45);
    vec2 around = vec2(cos(angle), sin(angle));
    // Flatter below the focus, where the ground is.
    around.y *= around.y > 0.0 ? 0.55 : 1.0;
    point = uFocus + around * radius * GLOW_RADIUS / toUnits;
    float pulse = 0.85 + 0.15 * sin(uTime * TAU / 6.0);
    vColor = mix(vec3(1.0), mix(vivid(GREEN, 1.15), vivid(GREEN_LIGHT, 1.6), seed.w), smoothstep(0.06, 0.2, radius));
    vAlpha = pow(1.0 - radius, 0.9) * mix(0.3, 1.0, seed.z) * pulse;
    size *= mix(1.4, 0.95, radius);
  } else if (isFigure) {
    point = uFocus + position.xy / toUnits;
    if (kind < ${FIGURE_KIND.shadow}.5) {
      vColor = FIGURE;
      vAlpha = mix(0.95, 0.15, smoothstep(0.1, 1.0, crest)) * mix(0.6, 1.0, seed.y);
    } else if (kind < ${FIGURE_KIND.body}.5) {
      // Only the loose points drift, so the outline stays still.
      point += crest * 0.3 * vec2(sin(uTime * 0.7 + seed.x * TAU), cos(uTime * 0.5 + seed.y * TAU)) / toUnits;
      vColor = FIGURE;
      vAlpha = crest > 0.0 ? mix(0.5, 1.0, seed.z) : 1.0;
    } else {
      vColor = mix(LILAC, GREEN_LIGHT, step(0.35, seed.x));
      vAlpha = crest * mix(0.12, 0.6, seed.y * seed.y) * (0.85 + 0.15 * sin(uTime + seed.z * TAU));
    }
  } else {
    isStar = true;
    float twinkle = 0.5 + 0.5 * sin(uTime * mix(0.5, 2.0, seed.y) + seed.x * TAU);
    vColor = mix(LILAC, vec3(1.0), seed.z);
    vAlpha = mix(0.15, 0.8, twinkle) * mix(0.5, 1.0, seed.w);
  }

  if (!isStar) {
    // Sampled around the resting position, so the edge of the scatter dissolves point by
    // point. Texture row 0 is the top, matching y down.
    vec2 jitter = (vec2(hash(4.0), hash(5.0)) - 0.5) * (isFigure ? 0.016 : 0.09);
    vec2 offset = texture(uGrid, point + jitter / toUnits).xy;
    float reach = hash(6.0);
    // Squared: most points move a little, some fly, and a fifth stay behind.
    reach = smoothstep(0.2, 0.3, reach) * mix(0.15, 1.5, reach * reach);
    // Gentler on the figures, so a slow pass ruffles them and only a fast one takes them apart.
    if (isFigure) reach *= 0.22;
    float turn = (hash(1.0) + hash(7.0) - 1.0) * 2.4;
    offset = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * offset * reach;
    point += offset / toUnits;
  }

  gl_Position = vec4(point.x * 2.0 - 1.0, 1.0 - point.y * 2.0, 0.0, 1.0);
  gl_PointSize = isFigure ? position.z * uHeight : size * uPointScale;
}
`;

export const fragment = /* glsl */ `#version 300 es
precision mediump float;

in vec3 vColor;
in float vAlpha;

out vec4 fragColor;

void main() {
  float distanceToCenter = length(gl_PointCoord - 0.5) * 2.0;
  float alpha = clamp(vAlpha, 0.0, 1.0) * (1.0 - smoothstep(0.5, 1.0, distanceToCenter));
  fragColor = vec4(vColor * alpha, alpha);
}
`;
