import test from 'node:test';
import assert from 'node:assert/strict';
import { ScatterGrid } from '../../src/scripts/hero-scene/scatter-grid.ts';

const at = (g: ScatterGrid, x: number, y: number) => {
  const i = (Math.floor(y * g.rows) * g.cols + Math.floor(x * g.cols)) * 2;
  return [g.offsets[i], g.offsets[i + 1]];
};
const peak = (g: ScatterGrid) => Math.max(...g.offsets.map(Math.abs));
const run = (g: ScatterGrid, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) g.step(1 / 60);
};
const longest = (g: ScatterGrid) => {
  let max = 0;
  for (let i = 0; i < g.offsets.length; i += 2) {
    max = Math.max(max, Math.hypot(g.offsets[i], g.offsets[i + 1]));
  }
  return max;
};
// Peak offset of a sweep from x = 0.1 to 0.9, one push per frame.
const sweep = (screensPerSecond: number, hz: number) => {
  const g = new ScatterGrid(64, 36);
  const frames = Math.round((0.8 * hz) / screensPerSecond);
  let max = 0;
  for (let i = 0; i < frames + hz; i++) {
    if (i < frames) {
      const from = { x: 0.1 + (0.8 * i) / frames, y: 0.5 };
      const to = { x: 0.1 + (0.8 * (i + 1)) / frames, y: 0.5 };
      g.push(from, to, 16 / 9, 1 / hz);
    }
    g.step(1 / hz);
    max = Math.max(max, longest(g));
  }
  return max;
};

test('starts at rest', () => {
  assert.equal(new ScatterGrid(64, 36).isResting(), true);
});

test('pushes cells away from the cursor and leaves distant cells alone', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9, 1 / 60);
  run(g, 0.1);
  assert.ok(at(g, 0.54, 0.5)[0] > 0);
  assert.ok(at(g, 0.46, 0.5)[0] < 0);
  assert.deepEqual(at(g, 0.05, 0.05), [0, 0]);
});

test('faster movement pushes harder', () => {
  const slow = new ScatterGrid(64, 36);
  const fast = new ScatterGrid(64, 36);
  slow.push({ x: 0.49, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9, 1 / 60);
  fast.push({ x: 0.4, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9, 1 / 60);
  run(slow, 0.1);
  run(fast, 0.1);
  assert.ok(peak(fast) > peak(slow));
});

test('a fast flick leaves a continuous wake', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }, 16 / 9, 1 / 60);
  run(g, 0.1);
  for (let x = 0.15; x < 0.9; x += 0.05) {
    assert.ok(Math.hypot(...at(g, x, 0.55)) > 0, `no wake at ${x}`);
  }
});

test('settles back to rest', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.5 }, 16 / 9, 1 / 60);
  run(g, 5);
  assert.equal(g.isResting(), true);
  assert.equal(peak(g), 0);
});

test('stays bounded under constant input and after a long pause', () => {
  const g = new ScatterGrid(64, 36);
  // Leaves room for Float32 rounding of a vector clamped to exactly the limit.
  const limit = 0.35 + 1e-6;
  for (let i = 0; i < 600; i++) {
    g.push({ x: 0.45, y: 0.5 }, { x: 0.55, y: 0.5 }, 16 / 9, 1 / 60);
    g.step(1 / 60);
    assert.ok(longest(g) <= limit);
  }
  g.step(300);
  assert.ok(Number.isFinite(longest(g)) && longest(g) <= limit);
});

test('clamps a long step to 0.05 seconds', () => {
  const paused = new ScatterGrid(64, 36);
  const reference = new ScatterGrid(64, 36);
  for (const g of [paused, reference]) {
    g.push({ x: 0.45, y: 0.5 }, { x: 0.55, y: 0.5 }, 16 / 9, 1 / 60);
  }
  paused.step(300);
  reference.step(0.05);
  assert.deepEqual(paused.offsets, reference.offsets);
});

test('repeating a push does not accumulate', () => {
  const once = new ScatterGrid(64, 36);
  const often = new ScatterGrid(64, 36);
  once.push({ x: 0.45, y: 0.5 }, { x: 0.55, y: 0.5 }, 16 / 9, 1 / 60);
  for (let i = 0; i < 10; i++) {
    often.push({ x: 0.45, y: 0.5 }, { x: 0.55, y: 0.5 }, 16 / 9, 1 / 60);
  }
  once.step(1 / 60);
  often.step(1 / 60);
  assert.ok(Math.abs(longest(often) - longest(once)) < 1e-6);
});

for (const hz of [60, 120]) {
  test(`scatter grows with cursor speed at ${hz} Hz`, () => {
    const [crawl, slow, medium, fast] = [0.1, 0.3, 1, 4].map((speed) => sweep(speed, hz));
    const table = `0.1: ${crawl}, 0.3: ${slow}, 1: ${medium}, 4: ${fast}`;
    assert.ok(slow < medium && medium < fast, table);
    assert.ok(crawl <= medium, table);
  });
}

test('very slow movement never builds up more scatter than normal movement', () => {
  for (const hz of [60, 120]) {
    const normal = sweep(0.5, hz);
    for (const speed of [0.01, 0.03, 0.06, 0.1, 0.2]) {
      const slow = sweep(speed, hz);
      assert.ok(slow <= normal, `speed ${speed} at ${hz} Hz: ${slow} against ${normal}`);
    }
  }
});

test('scatter does not depend on the frame rate', () => {
  for (const speed of [0.1, 0.3, 1, 4]) {
    const at60 = sweep(speed, 60);
    const at120 = sweep(speed, 120);
    const gap = Math.abs(at60 - at120) / Math.max(at60, at120);
    assert.ok(gap <= 0.2, `speed ${speed}: ${at60} at 60 Hz, ${at120} at 120 Hz`);
  }
});

test('ignores invalid input', () => {
  const g = new ScatterGrid(64, 36);
  const a = { x: 0.4, y: 0.5 };
  const b = { x: 0.6, y: 0.5 };
  for (const bad of [NaN, Infinity, -Infinity]) {
    g.push({ x: bad, y: 0.5 }, b, 16 / 9, 1 / 60);
    g.push(a, { x: 0.6, y: bad }, 16 / 9, 1 / 60);
    g.push(a, b, bad, 1 / 60);
    g.push(a, b, 16 / 9, bad);
  }
  for (const bad of [0, -1]) {
    g.push(a, b, bad, 1 / 60);
    g.push(a, b, 16 / 9, bad);
  }
  assert.equal(g.isResting(), true);
  g.step(1 / 60);
  assert.ok(g.offsets.every((value) => value === 0));
});
