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

test('starts at rest', () => {
  assert.equal(new ScatterGrid(64, 36).isResting(), true);
});

test('pushes cells away from the cursor and leaves distant cells alone', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9);
  run(g, 0.1);
  assert.ok(at(g, 0.54, 0.5)[0] > 0);
  assert.ok(at(g, 0.46, 0.5)[0] < 0);
  assert.deepEqual(at(g, 0.05, 0.05), [0, 0]);
});

test('faster movement pushes harder', () => {
  const slow = new ScatterGrid(64, 36);
  const fast = new ScatterGrid(64, 36);
  slow.push({ x: 0.49, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9);
  fast.push({ x: 0.4, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9);
  run(slow, 0.1);
  run(fast, 0.1);
  assert.ok(peak(fast) > peak(slow));
});

test('a fast flick leaves a continuous wake', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }, 16 / 9);
  run(g, 0.1);
  for (let x = 0.15; x < 0.9; x += 0.05) {
    assert.ok(Math.hypot(...at(g, x, 0.55)) > 0, `no wake at ${x}`);
  }
});

test('settles back to rest', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.5 }, 16 / 9);
  run(g, 5);
  assert.equal(g.isResting(), true);
  assert.equal(peak(g), 0);
});

test('stays bounded under constant input and after a long pause', () => {
  const g = new ScatterGrid(64, 36);
  for (let i = 0; i < 600; i++) {
    g.push({ x: 0.45, y: 0.5 }, { x: 0.55, y: 0.5 }, 16 / 9);
    g.step(1 / 60);
  }
  assert.ok(peak(g) <= 0.35);
  g.step(300);
  assert.ok(Number.isFinite(peak(g)) && peak(g) <= 0.35);
});
