import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIGURE_KIND,
  PLACEMENTS,
  createFigures,
  figureCount,
  figureSteps,
  isInside,
  type Silhouette,
} from '../../src/scripts/hero-scene/figures.ts';
import { FIGURE_BOX, FIGURE_GROUND as ground, FRAMINGS, KIND } from '../../src/scripts/hero-scene/layout.ts';
import { MAN, WOMAN } from '../../src/scripts/hero-scene/silhouettes.ts';

const BUDGET = { desktop: 8000, mobile: 4000 };
const SCREENS = {
  desktop: [1024 / 768, 1440 / 900, 1920 / 1080, 2560 / 1080],
  mobile: [360 / 740, 390 / 844, 768 / 1024],
};
const [man, woman] = PLACEMENTS;

test('inside means inside any of the outlines', () => {
  const square = (x: number): Silhouette[number] => [[x, 0], [x + 10, 0], [x + 10, 10], [x, 10]];
  const shape = [square(0), square(5)];
  assert.ok(isInside(shape, 2, 5));
  assert.ok(isInside(shape, 7, 5));
  assert.ok(isInside(shape, 13, 5));
  assert.ok(!isInside(shape, 16, 5));
  assert.ok(!isInside(shape, 7, 11));
});

test('the man stands on the left and the woman on the right, centered on the focus', () => {
  assert.equal(man.silhouette, MAN);
  assert.equal(woman.silhouette, WOMAN);
  assert.equal(man.scale, 1);
  assert.equal(woman.scale, 0.92);
  assert.ok(Math.abs(woman.x - man.x - 0.38) < 1e-9);
  const edges = PLACEMENTS.flatMap(({ silhouette, scale, x }) =>
    silhouette.flat().map((point) => x + (point[0] / 1000) * scale),
  );
  assert.ok(Math.abs(Math.min(...edges) + Math.max(...edges)) < 0.01);
});

for (const name of ['desktop', 'mobile'] as const) {
  const framing = FRAMINGS[name];
  const { height, points } = framing.figures;
  const set = createFigures(framing, 11);
  const indices = Array.from({ length: set.count }, (_, i) => i);
  const ofKind = (kind: number) => indices.filter((i) => set.kind[i] === kind);
  /** Offset from the focus in heights of the man. */
  const at = (i: number) => ({ x: set.position[i * 3] / height, y: set.position[i * 3 + 1] / height });
  const inBodies = (x: number, y: number) =>
    PLACEMENTS.some((figure) =>
      isInside(
        figure.silhouette,
        ((x - figure.x) / figure.scale) * 1000,
        ((y - ground) / figure.scale) * 1000 + 1000,
      ),
    );
  const body = ofKind(FIGURE_KIND.body);
  const solid = body.filter((i) => set.crest[i] === 0);
  const strays = body.filter((i) => set.crest[i] > 0);

  test(`${name}: the figures have exactly their points, within the budget`, () => {
    assert.equal(set.count, figureCount(framing));
    assert.ok(set.count <= BUDGET[name]);
    assert.equal(set.position.length, set.count * 3);
    assert.equal(set.seed.length, set.count * 4);
    assert.equal(set.crest.length, set.count);
    assert.equal(ofKind(FIGURE_KIND.shadow).length, points.shadow);
    assert.equal(solid.length, points.body);
    assert.equal(strays.length, points.stray);
    assert.equal(ofKind(FIGURE_KIND.rim).length, points.rim);
    assert.ok(set.position.every(Number.isFinite));
    assert.ok(set.seed.every((value) => value >= 0 && value < 1));
  });

  test(`${name}: body and rim points are inside the silhouettes`, () => {
    for (const i of [...solid, ...ofKind(FIGURE_KIND.rim)]) assert.ok(inBodies(at(i).x, at(i).y));
  });

  test(`${name}: the few strays stay close to the outline`, () => {
    assert.ok(strays.length < solid.length * 0.08);
    for (const i of strays) assert.ok(set.crest[i] / height < 0.06);
  });

  test(`${name}: the bodies have no hole as large as a point`, () => {
    const cell = set.position[solid[0] * 3 + 2] / height;
    const filled = new Set(solid.map((i) => `${Math.floor(at(i).x / cell)}:${Math.floor(at(i).y / cell)}`));
    for (let column = -40; column < 40; column++) {
      for (let row = -60; row < 60; row++) {
        const corners = [0.01, 0.5, 0.99].flatMap((u) =>
          [0.01, 0.5, 0.99].map((v) => [(column + u) * cell, (row + v) * cell]),
        );
        if (!corners.every(([x, y]) => inBodies(x, y))) continue;
        assert.ok(filled.has(`${column}:${row}`), `hole in cell ${column}:${row}`);
      }
    }
  });

  test(`${name}: the outline is traced without gaps`, () => {
    const reach = set.position[solid[0] * 3 + 2] / height;
    const points = solid.map(at);
    for (const { silhouette, scale, x } of PLACEMENTS) {
      for (const outline of silhouette) {
        const others = silhouette.filter((other) => other !== outline);
        for (const [px, py] of outline) {
          if (isInside(others, px, py)) continue;
          const edge = { x: x + (px / 1000) * scale, y: ground - (1 - py / 1000) * scale };
          assert.ok(
            points.some((point) => Math.hypot(point.x - edge.x, point.y - edge.y) < reach * 0.8),
            `gap at ${px}, ${py}`,
          );
        }
      }
    }
  });

  test(`${name}: both stand on the ground line at their own height`, () => {
    for (const { x, scale } of PLACEMENTS) {
      const own = solid.map(at).filter((point) => Math.abs(point.x - x) < 0.15);
      const top = Math.min(...own.map((point) => point.y));
      const bottom = Math.max(...own.map((point) => point.y));
      assert.ok(Math.abs(bottom - ground) < 0.02);
      assert.ok(Math.abs(top - (ground - scale)) < 0.02);
    }
  });

  test(`${name}: shadows are drawn first and rims last, after every other kind`, () => {
    assert.ok(Math.min(...Object.values(FIGURE_KIND)) > Math.max(...Object.values(KIND)));
    for (let i = 1; i < set.count; i++) assert.ok(set.kind[i] >= set.kind[i - 1]);
  });

  test(`${name}: the shadow leaves the feet toward the viewer and down-left`, () => {
    const shadow = ofKind(FIGURE_KIND.shadow);
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const near = shadow.filter((i) => set.crest[i] < 0.2).map(at);
    const far = shadow.filter((i) => set.crest[i] > 0.7).map(at);
    assert.ok(near.length > 0 && far.length > 0);
    assert.ok(mean(far.map(({ x }) => x)) < mean(near.map(({ x }) => x)) - 0.2);
    assert.ok(mean(far.map(({ y }) => y)) > mean(near.map(({ y }) => y)) + 0.2);
    assert.ok(shadow.every((i) => set.crest[i] >= 0 && set.crest[i] <= 1));
  });

  test(`${name}: every point fits in the exported box and on the screen`, () => {
    for (const i of indices) {
      const { x, y } = at(i);
      assert.ok(x > FIGURE_BOX.left && x < FIGURE_BOX.left + FIGURE_BOX.width, `x ${x}`);
      assert.ok(y > FIGURE_BOX.top && y < FIGURE_BOX.top + FIGURE_BOX.height, `y ${y}`);
      assert.ok(framing.focus.y + y * height < 1);
      for (const aspect of SCREENS[name]) {
        const left = framing.focus.x + (x * height) / aspect;
        assert.ok(left > 0 && left < 1);
      }
    }
  });

  test(`${name}: the same seed gives the same figures`, () => {
    assert.deepEqual(createFigures(framing, 11), set);
    assert.notDeepEqual(createFigures(framing, 12).position, set.position);
  });
}

test('the figures are built in many small steps', () => {
  const steps = figureSteps(FRAMINGS.desktop, 11);
  let count = 0;
  while (!steps.next().done) count++;
  assert.ok(count > 100);
});

test('a framing without figure points gives an empty set', () => {
  const figures = { ...FRAMINGS.desktop.figures, points: { shadow: 0, body: 0, stray: 0, rim: 0 } };
  assert.equal(createFigures({ ...FRAMINGS.desktop, figures }, 11).count, 0);
});
