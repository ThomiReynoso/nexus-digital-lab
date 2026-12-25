import test from 'node:test';
import assert from 'node:assert/strict';
import { figureCount } from '../../src/scripts/hero-scene/figures.ts';
import type { Framing } from '../../src/scripts/hero-scene/layout.ts';
import { FRAMINGS } from '../../src/scripts/hero-scene/layout.ts';
import { createSceneRenderer } from '../../src/scripts/hero-scene/renderer.ts';
import { QUALITY } from '../../src/scripts/hero-scene/quality.ts';
import { ScatterGrid } from '../../src/scripts/hero-scene/scatter-grid.ts';

const LINK_STATUS = 0x8b82;
const framing: Framing = { ...FRAMINGS.mobile, count: 400 };

/** A canvas whose WebGL2 context counts live objects and records the calls that matter. */
const fakeCanvas = ({ links = true, onCall = (_name: string, _args: unknown[] = []) => {} } = {}) => {
  const alive = new Set<object>();
  const calls: string[] = [];
  const state = { lost: false, resizes: 0 };

  const known: Record<string, unknown> = {
    LINK_STATUS,
    isContextLost: () => state.lost,
    getExtension: () => null,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => 'broken on purpose',
    getProgramParameter: (_: object, name: number) => (name === LINK_STATUS ? links : 0),
  };
  const gl = new Proxy(known, {
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      if (key in target) return target[key];
      if (/^[A-Z]/.test(key)) return key;
      if (!/^[a-z]+[A-Z]|^viewport$|^clear$|^enable$|^disable$/.test(key)) return undefined;
      return (...args: unknown[]) => {
        const object = args[0] as object;
        calls.push(key);
        onCall(key, args);
        if (key.startsWith('create')) {
          const created = {};
          alive.add(created);
          return created;
        }
        if (key.startsWith('delete')) alive.delete(object);
        return undefined;
      };
    },
  });

  const size = { width: 640, height: 360 };
  const canvas = {
    style: {},
    getContext: () => gl,
    get width() {
      return size.width;
    },
    set width(value) {
      size.width = value;
      state.resizes++;
    },
    get height() {
      return size.height;
    },
    set height(value) {
      size.height = value;
      state.resizes++;
    },
  };
  known.canvas = canvas;
  return { canvas: canvas as unknown as HTMLCanvasElement, alive, calls, state };
};

const start = (canvas: HTMLCanvasElement, signal = new AbortController().signal) =>
  createSceneRenderer(canvas, framing, new ScatterGrid(4, 4), signal);

test('the program, the buffers and the first frame are built in separate tasks', async () => {
  let task = 0;
  const taskOf = new Map<string, number>();
  const { canvas } = fakeCanvas({ onCall: (name) => taskOf.set(name, task) });
  const channel = new MessageChannel();
  // Counts tasks for as long as it runs, so equal numbers mean that nothing ran in between.
  channel.port1.onmessage = () => {
    task++;
    channel.port2.postMessage(null);
  };
  channel.port2.postMessage(null);
  await start(canvas);
  const ready = task;
  channel.port1.close();

  const linked = taskOf.get('linkProgram') ?? NaN;
  const uploaded = taskOf.get('bufferData') ?? NaN;
  assert.ok(linked < uploaded, `linked in ${linked}, uploaded in ${uploaded}`);
  assert.ok(uploaded < ready, `uploaded in ${uploaded}, ready in ${ready}`);
});

test('building leaves the canvas alone, because it may still show the previous scene', async () => {
  const { canvas, calls, state } = fakeCanvas();
  await start(canvas);
  assert.equal(state.resizes, 0);
  assert.equal(canvas.style.width, undefined);
  assert.ok(!calls.includes('clear') && !calls.includes('drawArrays'));
});

test('dispose deletes every object', async () => {
  const { canvas, alive } = fakeCanvas();
  const renderer = await start(canvas);
  assert.ok(alive.size > 0);
  renderer?.dispose();
  assert.equal(alive.size, 0);
});

for (const [gap, call] of [
  ['after the program', 'linkProgram'],
  ['before the first frame', 'bufferData'],
]) {
  test(`an abort in the gap ${gap} deletes every object`, async () => {
    const controller = new AbortController();
    const { canvas, alive } = fakeCanvas({
      onCall: (name) => {
        if (name === call) controller.abort();
      },
    });
    await assert.rejects(start(canvas, controller.signal), { name: 'AbortError' });
    assert.equal(alive.size, 0);
  });

  test(`a context lost in the gap ${gap} deletes every object`, async () => {
    const fake = fakeCanvas({
      onCall: (name) => {
        if (name === call) fake.state.lost = true;
      },
    });
    await assert.rejects(start(fake.canvas), /context was lost/);
    assert.equal(fake.alive.size, 0);
  });
}

test('an abort after the program never uploads the particles', async () => {
  const controller = new AbortController();
  const { canvas, calls } = fakeCanvas({
    onCall: (name) => {
      if (name === 'linkProgram') controller.abort();
    },
  });
  await assert.rejects(start(canvas, controller.signal), { name: 'AbortError' });
  assert.ok(!calls.includes('bufferData'));
});

test('an error while the buffers are built deletes the program', async () => {
  const { canvas, alive } = fakeCanvas({
    onCall: (name) => {
      if (name === 'createTexture') throw new Error('out of memory');
    },
  });
  await assert.rejects(start(canvas), /out of memory/);
  assert.equal(alive.size, 0);
});

test('shaders that do not link reject and delete every object', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { canvas, alive } = fakeCanvas({ links: false });
  await assert.rejects(start(canvas), /broken on purpose/);
  assert.equal(alive.size, 0);
});

test('the figures are drawn last, and keep all their points at half the particles', async (t) => {
  Object.assign(globalThis, { window: { devicePixelRatio: 1 } });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  const draws: { start: number; end: number }[] = [];
  const { canvas } = fakeCanvas({
    onCall: (name, args = []) => {
      const [, start, count] = args as number[];
      if (name === 'drawArrays') draws.push({ start, end: start + count });
    },
  });
  const renderer = await start(canvas);
  renderer?.resize(390, 844);
  renderer?.render(0);
  renderer?.setQuality(QUALITY.halfParticles);
  renderer?.render(0);
  const end = framing.count + figureCount(framing);
  assert.deepEqual(draws, [{ start: 0, end }, { start: framing.count / 2, end }]);
});
