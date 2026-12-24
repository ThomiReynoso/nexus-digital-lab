import { KIND } from './layout.ts';

// Positions are viewport fractions with y down. Distances, including grid offsets,
// are in height units: x fractions are multiplied by uAspect to get them.
export const vertex = /* glsl */ `#version 300 es

in vec3 position; // x, y, depth
in vec4 seed;
in float kind;
in float crest; // distance below the dune crest, in viewport fractions

uniform float uTime;
uniform float uAspect;
uniform float uPixelRatio;
uniform vec2 uFocus;
uniform vec2 uStream[4];
uniform highp sampler2D uGrid;

out vec3 vColor;
out float vAlpha;

const float TAU = 6.28318530718;
const float GLOW_RADIUS = 0.38;
const float FOCUS_LIGHT_RADIUS = 0.35;

const vec3 LILAC_DEEP = vec3(123.0, 107.0, 176.0) / 255.0; // #7B6BB0
const vec3 LILAC = vec3(184.0, 169.0, 217.0) / 255.0; // #B8A9D9
const vec3 GREEN_LIGHT = vec3(184.0, 232.0, 174.0) / 255.0; // #B8E8AE
const vec3 GREEN = vec3(111.0, 207.0, 90.0) / 255.0; // #6FCF5A

// An extra random value in [0, 1), independent enough from the seed it comes from.
float hash(float salt) {
  return fract(sin(dot(seed, vec4(12.9898, 78.233, 37.719, 4.581)) + salt) * 43758.5453);
}

void main() {
  float depth = position.z;
  vec2 toUnits = vec2(uAspect, 1.0);
  vec2 point = position.xy;
  bool isStar = false;

  if (kind < ${KIND.dune}.5) {
    point.y += 0.006 * sin(uTime * 0.6 + position.x * 9.0 + depth * TAU);
    float nearFocus = 1.0 - smoothstep(0.0, FOCUS_LIGHT_RADIUS, distance(point * toUnits, uFocus * toUnits));
    float crestLight = exp(-crest / 0.035);
    vColor = mix(LILAC_DEEP, LILAC, max(crestLight * seed.x, nearFocus));
    vAlpha = mix(0.3, 0.9, crestLight) * mix(0.65, 1.0, seed.y) + 0.35 * nearFocus;
  } else if (kind < ${KIND.stream}.5) {
    float t = fract(seed.x + uTime * 0.03);
    float u = 1.0 - t;
    point = u * u * u * uStream[0] + 3.0 * u * u * t * uStream[1]
      + 3.0 * u * t * t * uStream[2] + t * t * t * uStream[3];
    vec2 tangent = 3.0 * (u * u * (uStream[1] - uStream[0])
      + 2.0 * u * t * (uStream[2] - uStream[1])
      + t * t * (uStream[3] - uStream[2])) * toUnits;
    vec2 normal = normalize(vec2(-tangent.y, tangent.x));
    float spread = 0.10 * pow(u, 1.5) + 0.004;
    // Sum of two uniforms: triangular, so the core is denser than the edges.
    point += normal * (seed.y + seed.z - 1.0) * spread / toUnits;
    vColor = mix(LILAC_DEEP, LILAC, smoothstep(0.0, 0.8, t));
    vColor = mix(vColor, vec3(1.0), smoothstep(0.8, 1.0, t));
    vAlpha = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.94, 1.0, t)) * mix(0.45, 0.95, seed.w);
  } else if (kind < ${KIND.glow}.5) {
    float angle = seed.x * TAU;
    float radius = seed.y * seed.y;
    point = uFocus + vec2(cos(angle), sin(angle)) * radius * GLOW_RADIUS / toUnits;
    float pulse = 0.8 + 0.2 * sin(uTime * TAU / 6.0);
    vColor = mix(GREEN_LIGHT, GREEN, radius);
    vAlpha = (1.0 - radius) * mix(0.35, 0.85, seed.z) * pulse;
  } else {
    isStar = true;
    float twinkle = 0.5 + 0.5 * sin(uTime * mix(0.5, 2.0, seed.y) + seed.x * TAU);
    vColor = mix(LILAC, vec3(1.0), seed.z);
    vAlpha = mix(0.15, 0.8, twinkle) * mix(0.5, 1.0, seed.w);
  }

  if (!isStar) {
    // Sampled at the resting position. Texture row 0 is the top, matching y down.
    vec2 offset = texture(uGrid, point).xy * mix(0.35, 1.6, seed.w);
    float turn = (hash(1.0) * 2.0 - 1.0) * 0.9;
    offset = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * offset;
    point += offset / toUnits;
  }

  gl_Position = vec4(point.x * 2.0 - 1.0, 1.0 - point.y * 2.0, 0.0, 1.0);
  gl_PointSize = mix(1.0, 2.6, 0.6 * depth + 0.4 * hash(2.0)) * uPixelRatio;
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
