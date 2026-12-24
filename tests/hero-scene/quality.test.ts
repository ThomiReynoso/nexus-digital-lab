import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_DRAWING_PIXELS,
  QualityGovernor,
  cappedPixelRatio,
  evenFirstOrder,
} from '../../src/scripts/hero-scene/quality.ts';

const feed = (governor: QualityGovernor, intervalMs: number, frames: number) => {
  let level = governor.sample(intervalMs);
  for (let i = 1; i < frames; i++) level = governor.sample(intervalMs);
  return level;
};

test('pixel ratio follows the device up to the framing maximum', () => {
  assert.equal(cappedPixelRatio(1440, 900, 1, 2), 1);
  assert.equal(cappedPixelRatio(390, 844, 3, 1.5), 1.5);
});

test('pixel ratio drops so the drawing buffer stays within budget', () => {
  assert.equal(MAX_DRAWING_PIXELS, 3_700_000);
  for (const [width, height, ratio] of [[1920, 1080, 2], [3840, 2160, 1], [2560, 1440, 2]]) {
    const capped = cappedPixelRatio(width, height, ratio, 2);
    assert.ok(capped < ratio);
    assert.ok(Math.abs(width * height * capped ** 2 - MAX_DRAWING_PIXELS) < 1);
  }
});

test('pixel ratio stays usable for missing sizes and ratios', () => {
  assert.equal(cappedPixelRatio(0, 0, 2, 2), 2);
  assert.equal(cappedPixelRatio(800, 600, 0, 2), 1);
  assert.equal(cappedPixelRatio(800, 600, Number.NaN, 2), 1);
});

test('governor keeps full quality while frames are fast', () => {
  assert.equal(feed(new QualityGovernor(), 16.7, 600), 0);
});

test('governor decides only after 60 frames', () => {
  const governor = new QualityGovernor();
  assert.equal(feed(governor, 40, 59), 0);
  assert.equal(governor.sample(40), 1);
});

test('governor needs a median above 24 ms, so spikes do not count', () => {
  const governor = new QualityGovernor();
  assert.equal(feed(governor, 24, 60), 0);
  feed(governor, 16, 31);
  assert.equal(feed(governor, 200, 29), 0);
});

test('governor steps down once per window and stops at the still image', () => {
  const governor = new QualityGovernor();
  assert.equal(feed(governor, 40, 60), 1);
  assert.equal(feed(governor, 40, 60), 2);
  assert.equal(feed(governor, 40, 60), 3);
  assert.equal(feed(governor, 40, 600), 3);
});

test('governor never steps back up', () => {
  const governor = new QualityGovernor();
  feed(governor, 40, 60);
  assert.equal(feed(governor, 8, 600), 1);
});

test('governor reset clears samples and keeps the level', () => {
  const governor = new QualityGovernor();
  feed(governor, 40, 60);
  feed(governor, 40, 59);
  governor.reset();
  assert.equal(governor.sample(40), 1);
  assert.equal(feed(governor, 40, 59), 2);
});

test('even-first order is a permutation whose first half samples every other item', () => {
  assert.deepEqual([...evenFirstOrder(7)], [0, 2, 4, 6, 1, 3, 5]);
  assert.deepEqual([...evenFirstOrder(4)], [0, 2, 1, 3]);
});
