import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPILE_TIMEOUT_MS, compileAhead } from '../../src/scripts/hero-scene/compile-ahead.ts';

const COMPLETION_STATUS = 0x91b1;

interface FakeOptions {
  parallel?: boolean;
  /** How many status reads happen before the driver is done. */
  readsUntilDone?: number;
  onRead?: (read: number) => void;
}

/** Counts live GL objects, and fails on any read that would wait for the driver. */
const fakeContext = ({ parallel = true, readsUntilDone = 1, onRead }: FakeOptions = {}) => {
  const alive = new Set<object>();
  const stats = { created: 0, reads: 0, lost: false };
  const create = () => {
    const object = {};
    alive.add(object);
    stats.created++;
    return object;
  };
  const gl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    getExtension: (name: string) =>
      parallel && name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: COMPLETION_STATUS } : null,
    createShader: create,
    createProgram: create,
    shaderSource: () => {},
    compileShader: () => {},
    attachShader: () => {},
    linkProgram: () => {},
    deleteShader: (object: object) => alive.delete(object),
    deleteProgram: (object: object) => alive.delete(object),
    isContextLost: () => stats.lost,
    getProgramParameter: (_: object, name: number) => {
      assert.equal(name, COMPLETION_STATUS);
      stats.reads++;
      onRead?.(stats.reads);
      return stats.reads >= readsUntilDone;
    },
  };
  return { gl: gl as unknown as WebGL2RenderingContext, alive, stats };
};

test('waits until the driver is done and keeps the program until it is released', async () => {
  const { gl, alive, stats } = fakeContext({ readsUntilDone: 3 });
  const release = await compileAhead(gl, 'v', 'f', new AbortController().signal);
  assert.equal(stats.reads, 3);
  assert.equal(alive.size, 3);
  release();
  assert.equal(alive.size, 0);
});

test('does nothing without the extension', async () => {
  const { gl, stats } = fakeContext({ parallel: false });
  const release = await compileAhead(gl, 'v', 'f', new AbortController().signal);
  release();
  assert.equal(stats.created, 0);
  assert.equal(stats.reads, 0);
});

test('an abort while waiting rejects and deletes every object', async () => {
  const controller = new AbortController();
  const { gl, alive, stats } = fakeContext({
    readsUntilDone: Infinity,
    onRead: (read) => {
      if (read === 2) controller.abort();
    },
  });
  await assert.rejects(compileAhead(gl, 'v', 'f', controller.signal), { name: 'AbortError' });
  assert.equal(stats.reads, 2);
  assert.equal(alive.size, 0);
});

test('an abort before the start creates nothing', async () => {
  const { gl, stats } = fakeContext();
  await assert.rejects(compileAhead(gl, 'v', 'f', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(stats.created, 0);
});

test('a lost context ends the wait', async () => {
  const fake = fakeContext({ readsUntilDone: Infinity });
  fake.stats.lost = true;
  await assert.rejects(compileAhead(fake.gl, 'v', 'f', new AbortController().signal), /context/);
  assert.equal(fake.alive.size, 0);
});

test('a driver that never reports back stops the wait but not the build', { timeout: 2000 }, async () => {
  assert.equal(COMPILE_TIMEOUT_MS, 5000);
  const { gl, alive, stats } = fakeContext({ readsUntilDone: Infinity });
  const release = await compileAhead(gl, 'v', 'f', new AbortController().signal, 40);
  assert.ok(stats.reads >= 1);
  assert.equal(alive.size, 3);
  release();
  assert.equal(alive.size, 0);
});
