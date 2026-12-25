import { Geometry, Mesh, Program, Renderer, Texture, type OGLRenderingContext } from 'ogl';

import { compileAhead } from './compile-ahead.ts';
import { figureSteps } from './figures.ts';
import { particleSteps, type Framing, type ParticleSet } from './layout.ts';
import { cappedPixelRatio, evenFirstOrder, QUALITY, reorder, type QualityLevel } from './quality.ts';
import type { ScatterGrid } from './scatter-grid.ts';
import { fragment, vertex } from './shaders.ts';
import { runInSlices, yieldBuild } from './slices.ts';

export interface SceneRenderer {
  /** Canvas pixels per CSS pixel, after every limit. */
  readonly pixelRatio: number;
  /** Size in CSS pixels. The canvas keeps whatever size its CSS gives it. */
  resize(width: number, height: number): void;
  /** Lowers the cost without rebuilding buffers. QUALITY.still is up to the caller. */
  setQuality(level: QualityLevel): void;
  render(timeSeconds: number): void;
  dispose(): void;
}

// OGL requests these when it starts. The first request of each waits for the GPU process.
const OGL_EXTENSIONS = [
  'EXT_color_buffer_float',
  'OES_texture_float_linear',
  'WEBGL_compressed_texture_astc',
  'EXT_texture_compression_bptc',
  'WEBGL_compressed_texture_s3tc',
  'WEBGL_compressed_texture_etc1',
  'WEBGL_compressed_texture_pvrtc',
  'WEBKIT_WEBGL_compressed_texture_pvrtc',
  'EXT_texture_filter_anisotropic',
];
const PARTICLE_SEED = 7;
const FIGURE_SEED = 11;
// CSS pixels of the size the scene was tuned at.
const REFERENCE_AREA = 1316 * 740;
const MAX_POINT_GROWTH = 1.4;

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: true,
  premultipliedAlpha: true,
  depth: false,
  stencil: false,
  antialias: false,
};

/** Deletes what the build has created so far. The newest entry runs first. */
type Cleanup = (() => void)[];

function runCleanup(cleanup: Cleanup): void {
  while (cleanup.length > 0) cleanup.pop()?.();
}

/** OGL resizes the canvas when it starts, which would clear the scene that is still on it. */
class CanvasRenderer extends Renderer {
  override setSize(): void {}
}

/**
 * Resolves to null when WebGL2 is unavailable. Rejects when the shaders do not build, the
 * context is lost or the signal aborts, and then leaves no GL objects behind. The slow parts
 * run in the background or in tasks of their own, and none of them touches the canvas: the
 * first resize() and render() are up to the caller.
 */
export async function createSceneRenderer(
  canvas: HTMLCanvasElement,
  framing: Framing,
  grid: ScatterGrid,
  signal: AbortSignal,
): Promise<SceneRenderer | null> {
  // Probed first because OGL silently falls back to WebGL1.
  const gl: WebGL2RenderingContext | null = canvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
  if (!gl) return null;

  const cleanup: Cleanup = [];
  const releaseCompiled = await compileAhead(gl, vertex, fragment, signal);
  try {
    const attributes = await runInSlices(setupSteps(gl, framing), signal);
    await yieldBuild(gl, signal);
    const program = buildProgram(gl, framing, cleanup);
    await yieldBuild(gl, signal);
    const scene = buildScene(canvas, gl, framing, grid, program, attributes, cleanup);
    // The caller draws the first frame, which is the next long step.
    await yieldBuild(gl, signal);
    return scene;
  } catch (error) {
    runCleanup(cleanup);
    throw error;
  } finally {
    releaseCompiled();
  }
}

/** Needs no OGL renderer, so the canvas is still free for the next step to take over. */
function buildProgram(gl: WebGL2RenderingContext, framing: Framing, cleanup: Cleanup): Program {
  const program = new Program(gl as OGLRenderingContext, {
    vertex,
    fragment,
    uniforms: {
      uTime: { value: 0 },
      uAspect: { value: 1 },
      uPointScale: { value: 1 },
      uHeight: { value: 1 },
      uFocus: { value: [framing.focus.x, framing.focus.y] },
      uStream: { value: framing.stream.map(({ x, y }) => [x, y]) },
    },
    cullFace: false,
    depthTest: false,
    depthWrite: false,
  });
  cleanup.push(() => {
    gl.deleteShader(program.vertexShader);
    gl.deleteShader(program.fragmentShader);
    program.remove();
  });

  const failure = buildFailure(gl, program);
  if (failure !== null) throw new Error(`Hero scene shaders failed to build: ${failure}`);

  // Points cover each other instead of adding up, so dense areas keep their color and grain.
  // The colors are already premultiplied by the fragment shader. This also turns blending on.
  program.setBlendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return program;
}

function buildScene(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  framing: Framing,
  grid: ScatterGrid,
  program: Program,
  attributes: ParticleSet,
  cleanup: Cleanup,
): SceneRenderer {
  const renderer = new CanvasRenderer({ canvas, ...CONTEXT_ATTRIBUTES });
  // Unbinds only if a newer renderer has not taken over this context.
  const unbind = () => {
    if (renderer.gl.renderer === renderer) gl.useProgram(null);
  };

  const texture = new Texture(renderer.gl, {
    image: grid.offsets,
    width: grid.cols,
    height: grid.rows,
    type: gl.FLOAT,
    format: gl.RG,
    internalFormat: gl.RG16F,
    minFilter: gl.LINEAR,
    magFilter: gl.LINEAR,
    wrapS: gl.CLAMP_TO_EDGE,
    wrapT: gl.CLAMP_TO_EDGE,
    generateMipmaps: false,
    // Row 0 of the grid is the top, and the shader samples with y down.
    flipY: false,
  });
  cleanup.push(() => gl.deleteTexture(texture.texture));

  const { uniforms } = program;
  uniforms.uGrid = { value: texture };

  const geometry = new Geometry(renderer.gl, {
    position: { size: 3, data: attributes.position },
    seed: { size: 4, data: attributes.seed },
    kind: { size: 1, data: attributes.kind },
    crest: { size: 1, data: attributes.crest },
  });
  cleanup.push(() => geometry.remove(), unbind);

  // Positions are not in world space, so bounds-based culling would be meaningless.
  const mesh = new Mesh(renderer.gl, {
    geometry,
    program,
    mode: gl.POINTS,
    frustumCulled: false,
  });

  let gridWasResting = false;
  let disposed = false;
  let quality: QualityLevel = QUALITY.full;
  let size = { width: 0, height: 0 };
  let pixelRatio = 1;

  const resize = (width: number, height: number) => {
    if (disposed || !(width > 0 && height > 0)) return;
    size = { width, height };
    const maxRatio = quality >= QUALITY.onePixelRatio ? 1 : framing.maxPixelRatio;
    pixelRatio = cappedPixelRatio(width, height, window.devicePixelRatio, maxRatio);
    // OGL would also write a fixed pixel size into the canvas style; layout belongs to the page.
    renderer.width = canvas.width = Math.round(width * pixelRatio);
    renderer.height = canvas.height = Math.round(height * pixelRatio);
    renderer.dpr = 1;
    uniforms.uAspect.value = width / height;
    uniforms.uHeight.value = canvas.height;
    // Larger screens spread the same points over more area, so each one grows a little.
    const growth = Math.sqrt(Math.sqrt((width * height) / REFERENCE_AREA));
    uniforms.uPointScale.value = pixelRatio * Math.min(Math.max(growth, 1), MAX_POINT_GROWTH);
  };

  return {
    get pixelRatio() {
      return pixelRatio;
    },
    resize,
    setQuality(level) {
      if (disposed) return;
      quality = level;
      // Leaves out the first half of the scene. The figures at the end always stay whole.
      const skipped = level >= QUALITY.halfParticles ? Math.ceil(framing.count / 2) : 0;
      geometry.setDrawRange(skipped, attributes.count - skipped);
      resize(size.width, size.height);
    },
    render(timeSeconds) {
      // A frame already queued by the caller may still arrive after dispose().
      if (disposed) return;
      const resting = grid.isResting();
      // Also uploads on the frame where the grid comes to rest, to clear the offsets.
      if (!resting || !gridWasResting) texture.needsUpdate = true;
      gridWasResting = resting;

      uniforms.uTime.value = timeSeconds;
      renderer.render({ scene: mesh, frustumCull: false });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      runCleanup(cleanup);
    },
  };
}

/** OGL only warns about compile and link errors, so the status is read here. */
function buildFailure(gl: WebGL2RenderingContext, program: Program): string | null {
  if (gl.getProgramParameter(program.program, gl.LINK_STATUS)) return null;

  const logs = [
    gl.getShaderInfoLog(program.vertexShader),
    gl.getShaderInfoLog(program.fragmentShader),
    gl.getProgramInfoLog(program.program),
  ];
  return logs.filter(Boolean).join('\n') || 'no GL log available';
}

/** Everything that can be done before OGL takes over the canvas. */
function* setupSteps(gl: WebGL2RenderingContext, framing: Framing): Generator<void, ParticleSet> {
  for (const name of OGL_EXTENSIONS) {
    gl.getExtension(name);
    yield;
  }

  // Sorted so that each half of the particles covers the whole scene.
  const particles = yield* particleSteps(framing, PARTICLE_SEED);
  const order = evenFirstOrder(particles.count);
  yield;
  // The figures go last in the buffers, so nothing of the scene is drawn over them.
  const figures = yield* figureSteps(framing, FIGURE_SEED);
  const position = reorder(particles.position, 3, order, figures.position);
  yield;
  const seed = reorder(particles.seed, 4, order, figures.seed);
  yield;
  const kind = reorder(particles.kind, 1, order, figures.kind);
  const crest = reorder(particles.crest, 1, order, figures.crest);
  return { count: particles.count + figures.count, position, seed, kind, crest };
}
