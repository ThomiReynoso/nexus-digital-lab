import test from 'node:test';
import assert from 'node:assert/strict';
import { runInSlices } from '../../src/scripts/hero-scene/slices.ts';

function* countTo(steps: number, onStep: (step: number) => void = () => {}): Generator<void, string> {
  for (let step = 1; step <= steps; step++) {
    onStep(step);
    yield;
  }
  return 'done';
}

const spin = (milliseconds: number) => {
  const end = performance.now() + milliseconds;
  while (performance.now() < end);
};

test('returns the result of the work', async () => {
  assert.equal(await runInSlices(countTo(1000), new AbortController().signal), 'done');
});

test('lets other tasks run when the work is long', async () => {
  let otherTasks = 0;
  const timer = setInterval(() => otherTasks++, 1);
  await runInSlices(countTo(20, () => spin(3)), new AbortController().signal);
  clearInterval(timer);
  assert.ok(otherTasks >= 3, `${otherTasks} other tasks ran`);
});

test('an abort stops the work at the next slice', async () => {
  const controller = new AbortController();
  let last = 0;
  const work = countTo(100, (step) => {
    last = step;
    spin(3);
    if (step === 5) controller.abort();
  });
  await assert.rejects(runInSlices(work, controller.signal), { name: 'AbortError' });
  assert.ok(last < 12, `stopped at step ${last}`);
});

test('an abort before the start does no work', async () => {
  let last = 0;
  const work = countTo(3, (step) => (last = step));
  await assert.rejects(runInSlices(work, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(last, 0);
});
