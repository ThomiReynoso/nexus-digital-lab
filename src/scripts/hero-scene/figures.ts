import {
  FIGURE_GROUND,
  KIND,
  mulberry32,
  randomFloat32,
  type Framing,
  type ParticleSet,
} from './layout.ts';
import { MAN, WOMAN } from './silhouettes.ts';

type Outline = readonly (readonly [number, number])[];

/** Closed outlines whose union is the shape, in thousandths of the figure's height. */
export type Silhouette = readonly Outline[];

export interface Placement {
  silhouette: Silhouette;
  /** Height relative to the man. */
  scale: number;
  /** Center relative to the focus, in heights of the man. */
  x: number;
}

/** In the order they are drawn, after every other kind of the scene. */
export const FIGURE_KIND = {
  shadow: KIND.star + 1,
  body: KIND.star + 2,
  rim: KIND.star + 3,
} as const;

// The arms reach different lengths, so these centers put the middle of the pair on the focus.
export const PLACEMENTS: readonly Placement[] = [
  { silhouette: MAN, scale: 1, x: -0.163 },
  { silhouette: WOMAN, scale: 0.92, x: 0.217 },
];

const OUTLINE_UNITS = 1000;
// More rows than an even grid has, so the points do not line up in visible rows.
const ROW_RATIO = 1.6;
const SCAN_ROWS = 200;
// Point diameter relative to the space between points. Large enough to close the gaps.
const BODY_COVER = 2.6;
const SHADOW_COVER = 2;
const DETAIL_COVER = 1.8;
// How far body points stay inside the outline, in point diameters, so it keeps its place.
const EDGE_INSET = 0.3;

// Distances below are in heights of the man.
const MAX_STRAY = 0.05;
const RIM_INSET = { min: 0.008, range: 0.03 };
/** Brightness of rim points where one part of the body overlaps another. */
const INNER_RIM = 0.45;
const SHADOW = { length: 0.52, lean: 0.62, spread: 0.6, jitter: 0.05 };

interface Span {
  y: number;
  from: number;
  to: number;
}

interface Edge {
  outline: Outline;
  from: readonly [number, number];
  /** Unit direction, with the inside of the outline on its normal's side. */
  direction: [number, number];
  normal: [number, number];
  length: number;
}

export function figureCount({ figures }: Framing): number {
  const { shadow, body, stray, rim } = figures.points;
  return shadow + body + stray + rim;
}

export function isInside(silhouette: Silhouette, x: number, y: number): boolean {
  return silhouette.some((outline) => {
    let inside = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [x1, y1] = outline[i];
      const [x2, y2] = outline[j];
      if (y1 > y !== y2 > y && x < x1 + ((y - y1) * (x2 - x1)) / (y2 - y1)) inside = !inside;
    }
    return inside;
  });
}

export function createFigures(framing: Framing, randomSeed: number): ParticleSet {
  const steps = figureSteps(framing, randomSeed);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/**
 * The two people and their shadows. Unlike the other kinds, x and y are offsets from the
 * focus in height units, and the third value is the point diameter in the same units, so the
 * bodies keep their shape and stay solid on every screen.
 * crest is the way to the tip of the shadow, the distance of a stray point from its body, or
 * the brightness of a rim point.
 */
export function* figureSteps(framing: Framing, randomSeed: number): Generator<void, ParticleSet> {
  const random = mulberry32(randomSeed);
  const { height, points } = framing.figures;
  const count = figureCount(framing);
  const position = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4);
  const kind = new Float32Array(count);
  const crest = new Float32Array(count);
  let next = 0;

  /** x and y in heights of the man, with y up from the ground. */
  const add = (particleKind: number, x: number, up: number, size: number, extra = 0) => {
    const at = next * 3;
    position[at] = x * height;
    position[at + 1] = (FIGURE_GROUND - up) * height;
    position[at + 2] = size * height;
    for (let i = 0; i < 4; i++) seed[next * 4 + i] = randomFloat32(random);
    kind[next] = particleKind;
    crest[next] = extra;
    next++;
  };

  const measured: { figure: Placement; area: number }[] = [];
  for (const figure of PLACEMENTS) {
    const spans = yield* spansOf(figure.silhouette, SCAN_ROWS);
    measured.push({ figure, area: (lengthOf(spans) / SCAN_ROWS) * figure.scale ** 2 });
  }
  const totalArea = measured.reduce((sum, { area }) => sum + area, 0);

  /** Spreads points evenly over both silhouettes. */
  function* fill(
    total: number,
    inset: number,
    place: (figure: Placement, x: number, y: number, spacing: number) => void,
  ): Generator<void, void> {
    if (total <= 0) return;
    const spacing = Math.sqrt(totalArea / total);
    let remaining = total;
    for (const [index, { figure, area }] of measured.entries()) {
      const isLast = index === measured.length - 1;
      const own = isLast ? remaining : Math.round((total * area) / totalArea);
      remaining -= own;
      const rows = Math.round((figure.scale / spacing) * ROW_RATIO);
      const spans = trim(yield* spansOf(figure.silhouette, rows), inset / figure.scale);
      const step = lengthOf(spans) / own;
      const alongOf = (index: number) => (index + 0.2 + 0.6 * random()) * step;
      let placed = 0;
      let passed = 0;
      let along = alongOf(0);
      for (const { y, from, to } of spans) {
        const end = passed + to - from;
        while (placed < own && along < end) {
          place(figure, from + along - passed, y, spacing);
          along = alongOf(++placed);
        }
        passed = end;
        yield;
      }
    }
  }

  yield* fill(points.shadow, 0, (figure, x, y, spacing) => {
    const away = 1 - y;
    const soft = SHADOW.jitter * away;
    add(
      FIGURE_KIND.shadow,
      figure.x +
        (x * (1 + SHADOW.spread * away) - SHADOW.lean * away) * figure.scale +
        (random() - 0.5) * soft,
      -SHADOW.length * away * figure.scale - random() * soft,
      spacing * SHADOW_COVER * (1 + 0.5 * away),
      away,
    );
  });

  // Evenly spaced points along the outlines keep them crisp, and the rest fills the inside.
  const bodySpacing = Math.sqrt(totalArea / Math.max(points.body, 1));
  const bodySize = bodySpacing * BODY_COVER;
  const inset = bodySize * EDGE_INSET;
  let filling = points.body;
  for (const figure of points.body > 0 ? PLACEMENTS : []) {
    for (const [x, y] of yield* trace(figure, bodySpacing, inset)) {
      add(FIGURE_KIND.body, figure.x + x * figure.scale, (1 - y) * figure.scale, bodySize);
      filling--;
    }
  }
  yield* fill(filling, inset, (figure, x, y) => {
    add(FIGURE_KIND.body, figure.x + x * figure.scale, (1 - y) * figure.scale, bodySize);
  });

  const edges = PLACEMENTS.map(({ silhouette }) => edgesOf(silhouette));
  /** A random place on the outlines, moved inward by the given distance. */
  const nearEdge = (index: number, inward: number) => {
    const figure = PLACEMENTS[index % PLACEMENTS.length];
    const { outline, from, direction, normal, length } = pick(edges[index % PLACEMENTS.length], random);
    const along = random() * length;
    const shift = (inward / figure.scale) * OUTLINE_UNITS;
    const edgeX = from[0] + direction[0] * along;
    const edgeY = from[1] + direction[1] * along;
    const x = edgeX + normal[0] * shift;
    const y = edgeY + normal[1] * shift;
    const others = figure.silhouette.filter((other) => other !== outline);
    return {
      x: figure.x + (x / OUTLINE_UNITS) * figure.scale,
      up: (1 - y / OUTLINE_UNITS) * figure.scale,
      inside: isInside(figure.silhouette, x, y),
      covered: isInside(others, edgeX, edgeY),
    };
  };

  for (let strays = 0, tries = 0; strays < points.stray; tries++) {
    const distance = MAX_STRAY * (0.08 + 0.92 * random() ** 3);
    const point = nearEdge(tries, -distance);
    if (!point.covered && !point.inside && point.up > 0) {
      add(FIGURE_KIND.body, point.x, point.up, bodySpacing * DETAIL_COVER, distance * height);
      strays++;
    }
    if (tries % 32 === 0) yield;
  }

  for (let rims = 0, tries = 0; rims < points.rim; tries++) {
    const point = nearEdge(tries, RIM_INSET.min + RIM_INSET.range * random() ** 2);
    if (point.inside) {
      const light = point.covered ? INNER_RIM : 1;
      add(FIGURE_KIND.rim, point.x, point.up, bodySpacing * DETAIL_COVER, light);
      rims++;
    }
    if (tries % 32 === 0) yield;
  }

  return { count, position, seed, kind, crest };
}

/** Evenly spaced points just inside the outer outline, in heights of the figure. */
function* trace(
  { silhouette, scale }: Placement,
  spacing: number,
  inset: number,
): Generator<void, [number, number][]> {
  const step = (spacing / scale) * OUTLINE_UNITS;
  const shift = (inset / scale) * OUTLINE_UNITS;
  const traced: [number, number][] = [];
  let along = 0;
  for (const { outline, from, direction, normal, length } of edgesOf(silhouette)) {
    const others = silhouette.filter((other) => other !== outline);
    for (; along < length; along += step) {
      const edgeX = from[0] + direction[0] * along;
      const edgeY = from[1] + direction[1] * along;
      const x = edgeX + normal[0] * shift;
      const y = edgeY + normal[1] * shift;
      if (isInside(others, edgeX, edgeY) || !isInside(silhouette, x, y)) continue;
      traced.push([x / OUTLINE_UNITS, y / OUTLINE_UNITS]);
    }
    along -= length;
    yield;
  }
  return traced;
}

/** Shortens spans at both ends, and drops those that are too narrow for it. */
function trim(spans: Span[], inset: number): Span[] {
  return spans
    .map(({ y, from, to }) => ({ y, from: from + inset, to: to - inset }))
    .filter(({ from, to }) => from < to);
}

/** The parts of evenly spaced rows that are inside the silhouette, in heights of the figure. */
function* spansOf(silhouette: Silhouette, rows: number): Generator<void, Span[]> {
  const spans: Span[] = [];
  for (let row = 0; row < rows; row++) {
    const y = (row + 0.5) / rows;
    const found = silhouette.flatMap((outline) => crossings(outline, y * OUTLINE_UNITS));
    found.sort((a, b) => a[0] - b[0]);
    let open: Span | null = null;
    for (const [start, end] of found) {
      const from = start / OUTLINE_UNITS;
      const to = end / OUTLINE_UNITS;
      if (open && from <= open.to) {
        open.to = Math.max(open.to, to);
      } else {
        open = { y, from, to };
        spans.push(open);
      }
    }
    yield;
  }
  return spans;
}

/** Start and end of each stretch of a horizontal line inside one outline. */
function crossings(outline: Outline, y: number): [number, number][] {
  const found: number[] = [];
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [x1, y1] = outline[i];
    const [x2, y2] = outline[j];
    if (y1 > y !== y2 > y) found.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
  }
  found.sort((a, b) => a - b);
  const pairs: [number, number][] = [];
  for (let i = 0; i < found.length; i += 2) pairs.push([found[i], found[i + 1]]);
  return pairs;
}

function lengthOf(spans: Span[]): number {
  return spans.reduce((sum, { from, to }) => sum + to - from, 0);
}

function edgesOf(silhouette: Silhouette): Edge[] {
  return silhouette.flatMap((outline) => {
    // The sign of the area tells which side of the edges is the inside.
    const side = Math.sign(signedArea(outline));
    return outline.map((from, i): Edge => {
      const to = outline[(i + 1) % outline.length];
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const direction: [number, number] = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
      const normal: [number, number] = [-direction[1] * side, direction[0] * side];
      return { outline, from, direction, normal, length };
    });
  });
}

function signedArea(outline: Outline): number {
  return outline.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = outline[(i + 1) % outline.length];
    return sum + (x * nextY - nextX * y) / 2;
  }, 0);
}

/** Longer edges are picked more often, so the points spread evenly along the outline. */
function pick(edges: Edge[], random: () => number): Edge {
  let rest = random() * edges.reduce((sum, { length }) => sum + length, 0);
  return edges.find(({ length }) => (rest -= length) < 0) ?? edges[edges.length - 1];
}
