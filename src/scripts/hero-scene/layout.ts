import type { Point } from './scatter-grid.ts';

export type FramingName = 'desktop' | 'mobile';

export interface FigurePoints {
  shadow: number;
  body: number;
  /** Points of the bodies that have come loose from the outline. */
  stray: number;
  rim: number;
}

export interface FigureFraming {
  /** Height of the man, in viewport fractions. */
  height: number;
  points: FigurePoints;
}

export interface Framing {
  count: number;
  maxPixelRatio: number;
  focus: Point;
  /** Cubic Bezier control points of the falling stream. */
  stream: [Point, Point, Point, Point];
  /** Dune crests from back to front, each sorted by x. */
  ridges: Point[][];
  figures: FigureFraming;
}

/** Ground line below the focus, in heights of the man. The glow ends up behind the torsos. */
export const FIGURE_GROUND = 0.5;

/** Area around the focus that holds both people and their shadows, in heights of the man. */
export const FIGURE_BOX = { left: -1.1, top: -0.6, width: 1.55, height: 1.75 } as const;

export const FRAMINGS: Record<FramingName, Framing> = {
  desktop: {
    count: 90000,
    maxPixelRatio: 2,
    focus: { x: 0.81, y: 0.86 },
    stream: [
      { x: 0.97, y: -0.05 },
      { x: 0.86, y: 0.3 },
      { x: 0.66, y: 0.62 },
      { x: 0.8, y: 0.84 },
    ],
    ridges: [
      [
        { x: 0, y: 0.365 },
        { x: 0.1, y: 0.39 },
        { x: 0.3, y: 0.54 },
        { x: 0.5, y: 0.76 },
        { x: 0.78, y: 0.87 },
        { x: 1, y: 0.9 },
      ],
      [
        { x: 0, y: 0.77 },
        { x: 0.15, y: 0.735 },
        { x: 0.3, y: 0.725 },
        { x: 0.5, y: 0.78 },
        { x: 0.75, y: 0.865 },
        { x: 1, y: 0.815 },
      ],
      [
        { x: 0, y: 0.89 },
        { x: 0.25, y: 0.845 },
        { x: 0.5, y: 0.885 },
        { x: 0.85, y: 0.885 },
        { x: 1, y: 0.895 },
      ],
    ],
    figures: { height: 0.115, points: { shadow: 2100, body: 5200, stray: 110, rim: 550 } },
  },
  mobile: {
    count: 30000,
    maxPixelRatio: 1.5,
    focus: { x: 0.5, y: 0.86 },
    stream: [
      { x: 0.95, y: -0.05 },
      { x: 0.9, y: 0.35 },
      { x: 0.2, y: 0.62 },
      { x: 0.49, y: 0.84 },
    ],
    ridges: [
      [
        { x: 0, y: 0.68 },
        { x: 0.2, y: 0.72 },
        { x: 0.5, y: 0.85 },
        { x: 1, y: 0.88 },
      ],
      [
        { x: 0, y: 0.82 },
        { x: 0.3, y: 0.83 },
        { x: 0.6, y: 0.89 },
        { x: 1, y: 0.83 },
      ],
      [
        { x: 0, y: 0.92 },
        { x: 0.4, y: 0.9 },
        { x: 1, y: 0.93 },
      ],
    ],
    figures: { height: 0.1, points: { shadow: 1000, body: 2650, stray: 50, rim: 280 } },
  },
};

export const KIND = { dune: 0, stream: 1, glow: 2, star: 3 } as const;

export interface ParticleSet {
  count: number;
  /** x, y, depth per particle. */
  position: Float32Array;
  /** Four values in [0, 1) per particle. */
  seed: Float32Array;
  /** One KIND value per particle. */
  kind: Float32Array;
  /** Distance below the ridge per dune particle, in viewport fractions; zero for other kinds. */
  crest: Float32Array;
}

// Stars take whatever remains of the budget (2%).
const DUNE_SHARE = 0.62;
const STREAM_SHARE = 0.24;
const GLOW_SHARE = 0.12;
const DUNE_DEPTHS = [0.2, 0.5, 0.9];
const FALLING_DEPTH = 0.5;
const STAR_HEIGHT = 0.85;
// Rows relative to the square root of the points on a ridge.
const ROW_RATIO = 0.5;
// Exponent above 1 packs rows near the crest.
const CREST_TIGHTENING = 1.4;
// Below 1 the points keep some of the woven look of a regular grid.
const GRID_JITTER = 0.5;
const STEP_POINTS = 512;

/** Monotone cubic interpolation: smooth, and never overshoots the ridge points. */
export function ridgeY(ridge: Point[], x: number, slopes = slopesOf(ridge)): number {
  const last = ridge.length - 1;
  if (x <= ridge[0].x) return ridge[0].y;
  if (x >= ridge[last].x) return ridge[last].y;

  let i = 0;
  while (x > ridge[i + 1].x) i++;

  const from = ridge[i];
  const to = ridge[i + 1];
  const width = to.x - from.x;
  const t = (x - from.x) / width;
  const t2 = t * t;
  const t3 = t2 * t;

  return (
    (2 * t3 - 3 * t2 + 1) * from.y +
    (t3 - 2 * t2 + t) * width * slopes[i] +
    (-2 * t3 + 3 * t2) * to.y +
    (t3 - t2) * width * slopes[i + 1]
  );
}

export function createParticles(framing: Framing, randomSeed: number): ParticleSet {
  const steps = particleSteps(framing, randomSeed);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** The work of createParticles, which can be spread over several tasks. */
export function* particleSteps(framing: Framing, randomSeed: number): Generator<void, ParticleSet> {
  const random = mulberry32(randomSeed);
  const { count, focus, ridges } = framing;
  const position = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4);
  const kind = new Float32Array(count);
  const crest = new Float32Array(count);
  let next = 0;

  const add = (particleKind: number, x: number, y: number, depth: number, below = 0) => {
    const at = next * 3;
    position[at] = x;
    position[at + 1] = y;
    position[at + 2] = depth;
    for (let i = 0; i < 4; i++) seed[next * 4 + i] = randomFloat32(random);
    kind[next] = particleKind;
    crest[next] = below;
    next++;
  };

  const dunes = Math.round(count * DUNE_SHARE);
  // Points follow the area under each ridge, so every dune has a similar density.
  const areas = ridges.map(areaBelow);
  const totalArea = areas.reduce((sum, area) => sum + area, 0);
  let remaining = dunes;
  for (const [index, ridge] of ridges.entries()) {
    const isLast = index === ridges.length - 1;
    const points = isLast ? remaining : Math.round((dunes * areas[index]) / totalArea);
    remaining -= points;
    const slopes = slopesOf(ridge);
    const rows = Math.round(Math.sqrt(points) * ROW_RATIO);
    for (let row = 0; row < rows; row++) {
      const columns = share(points, row, rows);
      for (let column = 0; column < columns; column++) {
        // Rounded first so y is computed for the x that gets stored.
        const stagger = row % 2 === 0 ? 0 : 0.5;
        const x = Math.fround(((column + stagger + random() * GRID_JITTER) % columns) / columns);
        const top = ridgeY(ridge, x, slopes);
        const depthDown = ((row + random() * GRID_JITTER) / rows) ** CREST_TIGHTENING;
        const below = (1 - top) * depthDown;
        add(KIND.dune, x, top + below, DUNE_DEPTHS[index], below);
      }
      yield;
    }
  }

  const stream = Math.round(count * STREAM_SHARE);
  for (let i = 0; i < stream; i++) {
    add(KIND.stream, focus.x, focus.y, FALLING_DEPTH);
    if (i % STEP_POINTS === 0) yield;
  }

  const glow = Math.round(count * GLOW_SHARE);
  for (let i = 0; i < glow; i++) {
    add(KIND.glow, focus.x, focus.y, FALLING_DEPTH);
    if (i % STEP_POINTS === 0) yield;
  }

  while (next < count) add(KIND.star, random(), random() * STAR_HEIGHT, 0);

  return { count, position, seed, kind, crest };
}

/** Area between a ridge and the bottom of the viewport, by the trapezoid rule. */
function areaBelow(ridge: Point[]): number {
  let area = 0;
  for (let i = 1; i < ridge.length; i++) {
    area += (ridge[i].x - ridge[i - 1].x) * (1 - (ridge[i].y + ridge[i - 1].y) / 2);
  }
  return area;
}

/** Size of one part when total is split into near-equal integer parts. */
function share(total: number, index: number, parts: number): number {
  return Math.floor((total * (index + 1)) / parts) - Math.floor((total * index) / parts);
}

function slopesOf(ridge: Point[]): number[] {
  return ridge.map((_, i) => slopeAt(ridge, i));
}

/** Zero at turning points, otherwise the harmonic mean of the neighboring secants. */
function slopeAt(ridge: Point[], i: number): number {
  const secant = (k: number) => (ridge[k + 1].y - ridge[k].y) / (ridge[k + 1].x - ridge[k].x);
  if (i === 0) return secant(0);
  if (i === ridge.length - 1) return secant(i - 1);

  const before = secant(i - 1);
  const after = secant(i);
  return before * after > 0 ? (2 * before * after) / (before + after) : 0;
}

/** Keeps values below 1 after they are rounded into a Float32Array. */
export function randomFloat32(random: () => number): number {
  return Math.min(Math.fround(random()), 1 - 2 ** -24);
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
