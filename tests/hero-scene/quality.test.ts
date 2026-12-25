import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRAME_RATE,
  MAX_DRAWING_PIXELS,
  QUALITY,
  QualityGovernor,
  cappedPixelRatio,
  evenFirstOrder,
  planFrame,
  reorder,
  type FrameClock,
  type FrameRate,
} from '../../src/scripts/hero-scene/quality.ts';

// A sharp screen by default, so every step down is available.
const sample = (
  governor: QualityGovernor,
  intervalMs: number,
  rate: FrameRate = FRAME_RATE.active,
  pixelRatio = 2,
) => governor.sample(intervalMs, rate, pixelRatio);

const feed = (
  governor: QualityGovernor,
  intervalMs: number,
  frames: number,
  rate?: FrameRate,
  pixelRatio?: number,
) => {
  let level = sample(governor, intervalMs, rate, pixelRatio);
  for (let i = 1; i < frames; i++) level = sample(governor, intervalMs, rate, pixelRatio);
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
  assert.equal(sample(governor, 40), 1);
});

test('governor needs a median above 24 ms, so spikes do not count', () => {
  const governor = new QualityGovernor();
  assert.equal(feed(governor, 24, 60), 0);
  feed(governor, 16, 31);
  assert.equal(feed(governor, 200, 29), 0);
});

test('governor steps down once per window and stops at the still image', () => {
  const governor = new QualityGovernor();
  assert.equal(feed(governor, 50, 60), 1);
  assert.equal(feed(governor, 50, 60), 2);
  assert.equal(feed(governor, 50, 60), 3);
  assert.equal(feed(governor, 50, 600), 3);
});

test('governor never steps back up', () => {
  const governor = new QualityGovernor();
  feed(governor, 40, 60);
  assert.equal(feed(governor, 8, 600), 1);
});

test('governor reset clears samples and keeps the level', () => {
  const governor = new QualityGovernor();
  feed(governor, 50, 60);
  feed(governor, 50, 59);
  governor.reset();
  assert.equal(sample(governor, 50), 1);
  assert.equal(feed(governor, 50, 59), 2);
});

test('even-first order is a permutation whose first half samples every other item', () => {
  assert.deepEqual([...evenFirstOrder(7)], [0, 2, 4, 6, 1, 3, 5]);
  assert.deepEqual([...evenFirstOrder(4)], [0, 2, 1, 3]);
});

test('governor accepts ordinary idle frames', () => {
  assert.equal(feed(new QualityGovernor(), 33.4, 600, FRAME_RATE.idle), 0);
  assert.equal(feed(new QualityGovernor(), 42, 600, FRAME_RATE.idle), 0);
});

test('governor steps down once when 60 idle frames have a median above 42 ms', () => {
  const governor = new QualityGovernor();
  assert.equal(feed(governor, 43, 59, FRAME_RATE.idle), 0);
  assert.equal(sample(governor, 43, FRAME_RATE.idle), 1);
  assert.equal(feed(governor, 33, 60, FRAME_RATE.idle), 1);
});

test('governor skips the pixel ratio step on a screen where it changes nothing', () => {
  for (const pixelRatio of [1, 0.7]) {
    const governor = new QualityGovernor();
    assert.equal(feed(governor, 50, 60, FRAME_RATE.active, pixelRatio), QUALITY.halfParticles);
    assert.equal(feed(governor, 50, 60, FRAME_RATE.active, pixelRatio), QUALITY.still);
  }
  const sharp = new QualityGovernor();
  assert.equal(feed(sharp, 50, 120, FRAME_RATE.active, 1.2), QUALITY.onePixelRatio);
});

test('a display capped at 30 fps gives up particles but never sharpness', () => {
  const governor = new QualityGovernor();
  assert.equal(feed(governor, 33.4, 60), QUALITY.halfParticles);
  assert.equal(feed(governor, 33.4, 6000), QUALITY.halfParticles);
  assert.equal(feed(governor, 33.4, 6000, FRAME_RATE.idle), QUALITY.halfParticles);
});

test('a steady 20 fps while active reaches the still', () => {
  assert.equal(feed(new QualityGovernor(), 50, 180), 3);
});

test('governor never judges active and idle frames in one window', () => {
  const governor = new QualityGovernor();
  feed(governor, 33, 59, FRAME_RATE.idle);
  assert.equal(sample(governor, 33, FRAME_RATE.active), 0);
  assert.equal(feed(governor, 33, 58, FRAME_RATE.active), 0);
  assert.equal(sample(governor, 33, FRAME_RATE.active), 1);
});

const clockAt = (rate: FrameRate, lastRender: number | null, nextDue: number): FrameClock => ({
  rate,
  lastRender,
  nextDue,
});

// Runs a display at the given refresh interval and returns every rendered frame.
const runDisplay = (refreshMs: number, seconds: number, active: boolean) => {
  let clock = clockAt(active ? FRAME_RATE.active : FRAME_RATE.idle, null, 0);
  const plans = [];
  for (let now = 1000; now < 1000 + seconds * 1000; now += refreshMs) {
    const plan = planFrame(clock, now, active);
    clock = plan.clock;
    if (plan.render) plans.push(plan);
  }
  return plans;
};

test('the first frame renders at once and is not sampled', () => {
  const plan = planFrame(clockAt(FRAME_RATE.active, null, 0), 5000, true);
  assert.equal(plan.render, true);
  assert.equal(plan.intervalMs, 0);
  assert.equal(plan.sampled, false);
});

test('frames are capped at 60 fps active and 30 fps idle on any display', () => {
  for (const hz of [60, 120, 144]) {
    const active = runDisplay(1000 / hz, 2, true).length;
    const idle = runDisplay(1000 / hz, 2, false).length;
    assert.ok(Math.abs(active - 120) <= 2, `${active} active frames at ${hz} Hz`);
    assert.ok(Math.abs(idle - 60) <= 2, `${idle} idle frames at ${hz} Hz`);
  }
});

test('steady frames are sampled at both rates', () => {
  for (const active of [true, false]) {
    const [, ...rest] = runDisplay(1000 / 60, 1, active);
    assert.ok(rest.every((plan) => plan.sampled));
  }
});

test('leaving idle renders at once and does not sample the long interval', () => {
  const plan = planFrame(clockAt(FRAME_RATE.idle, 1000, 1033), 1016, true);
  assert.equal(plan.render, true);
  assert.equal(plan.rateChanged, true);
  assert.equal(plan.sampled, false);
  assert.equal(plan.clock.rate, FRAME_RATE.active);
});

test('a frame that is not due keeps the schedule', () => {
  const clock = clockAt(FRAME_RATE.idle, 1000, 1033);
  const plan = planFrame(clock, 1016, false);
  assert.equal(plan.render, false);
  assert.deepEqual(plan.clock, clock);
});

test('the schedule does not try to catch up after a stall', () => {
  const plan = planFrame(clockAt(FRAME_RATE.active, 1000, 1016), 3000, true);
  assert.equal(plan.render, true);
  assert.equal(plan.intervalMs, 2000);
  assert.ok(plan.clock.nextDue > 3000);
});

test('reorder moves whole items and leaves the source alone', () => {
  const data = Float32Array.from([0, 1, 10, 11, 20, 21]);
  assert.deepEqual([...reorder(data, 2, Uint32Array.from([2, 0, 1]))], [20, 21, 0, 1, 10, 11]);
  assert.deepEqual([...data], [0, 1, 10, 11, 20, 21]);
});

test('reorder matches a copy item by item for every attribute size', () => {
  const count = 1001;
  const order = evenFirstOrder(count);
  for (const size of [1, 3, 4]) {
    const data = Float32Array.from({ length: count * size }, (_, i) => Math.sin(i));
    const expected = Array.from(order).flatMap((from) => [...data.slice(from * size, (from + 1) * size)]);
    assert.deepEqual([...reorder(data, size, order)], expected);
  }
});

for (const hz of [60, 60.05, 59.94]) {
  test(`a steady 20 fps while idle steps down on a ${hz} Hz display`, () => {
    const governor = new QualityGovernor();
    // The device misses two of every three refreshes.
    const sampled = runDisplay(3000 / hz, 4, false).filter((plan) => plan.sampled);
    const levels = sampled.map((plan) => sample(governor, plan.intervalMs, plan.clock.rate));
    assert.equal(levels[59], 1);
  });
}
