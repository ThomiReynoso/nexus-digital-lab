import { yieldBuild } from './slices.ts';

const POLL_MS = 8;
/** Longer than any normal compilation, so only a driver that never reports back gets here. */
export const COMPILE_TIMEOUT_MS = 5000;

/**
 * Lets the driver compile and link in the background. Building the same sources afterwards
 * is then quick, because the driver already has them. Call the returned function once that
 * is done. Without the extension it does nothing, and after the timeout it stops waiting. In
 * both cases the later build waits as usual.
 * Errors in the sources are left for that build to report.
 * Rejects when the signal aborts or the context is lost, and leaves no GL objects behind.
 */
export async function compileAhead(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  signal: AbortSignal,
  timeoutMs = COMPILE_TIMEOUT_MS,
): Promise<() => void> {
  signal.throwIfAborted();
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  if (!parallel) return () => {};

  const program = gl.createProgram();
  const shaders = [
    compile(gl, gl.VERTEX_SHADER, vertex),
    compile(gl, gl.FRAGMENT_SHADER, fragment),
  ];
  const release = () => {
    for (const shader of shaders) gl.deleteShader(shader);
    gl.deleteProgram(program);
  };

  try {
    for (const shader of shaders) if (shader) gl.attachShader(program, shader);
    gl.linkProgram(program);
    // Reading any other status, or a log, would block until the driver is done.
    const deadline = performance.now() + timeoutMs;
    do {
      await yieldBuild(gl, signal, POLL_MS);
    } while (
      !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) &&
      performance.now() < deadline
    );
    signal.throwIfAborted();
  } catch (error) {
    release();
    throw error;
  }
  return release;
}

function compile(gl: WebGL2RenderingContext, type: GLenum, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}
