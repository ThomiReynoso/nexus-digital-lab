// Short enough that a slice on a phone stays well under a 50 ms long task.
const SLICE_MS = 8;

/** Resolves in a later task, so input and rendering can run in between. */
export function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Gives way to other tasks in the middle of a build. Rejects when the build must not go on,
 * because the signal aborted or the context was lost in the meantime.
 */
export async function yieldBuild(
  gl: WebGL2RenderingContext,
  signal: AbortSignal,
  milliseconds = 0,
): Promise<void> {
  await wait(milliseconds);
  signal.throwIfAborted();
  if (gl.isContextLost()) throw new Error('The WebGL context was lost during the build');
}

/** Runs the steps of a generator, and gives way to other tasks whenever a slice is used up. */
export async function runInSlices<T>(work: Generator<void, T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let sliceEnd = performance.now() + SLICE_MS;
  let step = work.next();
  while (!step.done) {
    if (performance.now() >= sliceEnd) {
      await wait(0);
      signal.throwIfAborted();
      sliceEnd = performance.now() + SLICE_MS;
    }
    step = work.next();
  }
  return step.value;
}
