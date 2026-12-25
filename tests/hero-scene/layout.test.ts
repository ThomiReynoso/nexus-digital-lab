import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAMINGS, KIND, createParticles, particleSteps, ridgeY } from '../../src/scripts/hero-scene/layout.ts';

for (const [name, framing] of Object.entries(FRAMINGS)) {
  const set = createParticles(framing, 7);
  const indices = Array.from({ length: set.count }, (_, i) => i);
  const ofKind = (kind: number) => indices.filter((i) => set.kind[i] === kind);

  test(`${name}: buffers match the particle budget`, () => {
    assert.equal(set.count, framing.count);
    assert.equal(set.position.length, set.count * 3);
    assert.equal(set.seed.length, set.count * 4);
    assert.equal(set.kind.length, set.count);
    assert.ok(set.position.every(Number.isFinite));
  });

  test(`${name}: every kind is present and stars stay sparse`, () => {
    for (const kind of Object.values(KIND)) assert.ok(ofKind(kind).length > 0);
    assert.ok(ofKind(KIND.star).length < set.count * 0.03);
  });

  test(`${name}: dunes stay below the highest ridge`, () => {
    for (const i of ofKind(KIND.dune)) {
      const x = set.position[i * 3];
      const top = Math.min(...framing.ridges.map((r) => ridgeY(r, x)));
      assert.ok(set.position[i * 3 + 1] >= top - 0.002);
    }
  });

  test(`${name}: dunes fill every column from the highest ridge to the bottom`, () => {
    const columns = 100;
    const cells = Array.from({ length: columns }, (_, column) => {
      const x = (column + 0.5) / columns;
      const top = Math.min(...framing.ridges.map((r) => ridgeY(r, x)));
      const bands = Math.ceil((1 - top) / 0.03);
      return { top, filled: new Array<boolean>(bands).fill(false) };
    });
    for (const i of ofKind(KIND.dune)) {
      const x = set.position[i * 3];
      const { top, filled } = cells[Math.min(columns - 1, Math.floor(x * columns))];
      const band = Math.floor(((set.position[i * 3 + 1] - top) / (1 - top)) * filled.length);
      if (band >= 0) filled[Math.min(filled.length - 1, band)] = true;
    }
    cells.forEach(({ filled }, column) => assert.ok(filled.every(Boolean), `gap in column ${column}`));
  });

  test(`${name}: dunes tighten toward each crest`, () => {
    const depths = [...new Set(ofKind(KIND.dune).map((i) => set.position[i * 3 + 2]))];
    assert.equal(depths.length, framing.ridges.length);
    depths.sort((a, b) => a - b).forEach((depth, index) => {
      const dunes = ofKind(KIND.dune).filter((i) => set.position[i * 3 + 2] === depth);
      const upper = dunes.filter((i) => {
        const top = ridgeY(framing.ridges[index], set.position[i * 3]);
        return set.position[i * 3 + 1] < (top + 1) / 2;
      });
      assert.ok(upper.length > dunes.length * 0.6);
    });
  });

  test(`${name}: seeds are in [0, 1)`, () => {
    assert.ok(set.seed.every((value) => value >= 0 && value < 1));
  });

  test(`${name}: crest is the distance below the ridge of each dune, and zero elsewhere`, () => {
    const depths = [...new Set(ofKind(KIND.dune).map((i) => set.position[i * 3 + 2]))].sort((a, b) => a - b);
    assert.equal(set.crest.length, set.count);
    for (let i = 0; i < set.count; i++) {
      if (set.kind[i] !== KIND.dune) {
        assert.equal(set.crest[i], 0);
        continue;
      }
      const [x, y, depth] = set.position.subarray(i * 3, i * 3 + 3);
      const expected = y - ridgeY(framing.ridges[depths.indexOf(depth)], x);
      assert.ok(set.crest[i] >= 0 && Math.abs(set.crest[i] - expected) < 1e-6);
    }
  });

  test(`${name}: each ridge fills its own columns down to the bottom`, () => {
    const columns = 50;
    const bands = 6;
    const depths = [...new Set(ofKind(KIND.dune).map((i) => set.position[i * 3 + 2]))].sort((a, b) => a - b);
    const filled = new Set<string>();
    for (const i of ofKind(KIND.dune)) {
      const [x, y, depth] = set.position.subarray(i * 3, i * 3 + 3);
      const ridge = depths.indexOf(depth);
      const top = ridgeY(framing.ridges[ridge], x);
      const column = Math.min(columns - 1, Math.floor(x * columns));
      // Rounding can put a point on the crest a hair above it.
      const below = Math.max(0, y - top) / (1 - top);
      const band = Math.min(bands - 1, Math.floor(below * bands));
      filled.add(`${ridge}:${column}:${band}`);
    }
    assert.equal(filled.size, framing.ridges.length * columns * bands);
  });

  test(`${name}: the same seed gives the same scene`, () => {
    assert.deepEqual(createParticles(framing, 7).position, set.position);
  });
}

test('particles are built in many small steps', () => {
  const steps = particleSteps(FRAMINGS.desktop, 7);
  let count = 0;
  let result = steps.next();
  while (!result.done) {
    count++;
    result = steps.next();
  }
  assert.ok(count > 100);
  assert.deepEqual(result.value, createParticles(FRAMINGS.desktop, 7));
});

test('ridge curves pass through their points and clamp outside them', () => {
  const ridge = FRAMINGS.desktop.ridges[0];
  assert.ok(Math.abs(ridgeY(ridge, 0.3) - 0.54) < 1e-6);
  assert.equal(ridgeY(ridge, -1), ridge[0].y);
  assert.equal(ridgeY(ridge, 2), ridge.at(-1)!.y);
});
