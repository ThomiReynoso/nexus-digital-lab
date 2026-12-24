import { Geometry, Mesh, Program, Renderer, Texture } from 'ogl';

import { compileAhead } from './compile-ahead.ts';
import { particleSteps, type Framing, type ParticleSet } from './layout.ts';
import { cappedPixelRatio, evenFirstOrder, QUALITY, reorder, type QualityLevel } from './quality.ts';
import type { ScatterGrid } from './scatter-grid.ts';
import { fragment, vertex } from './shaders.ts';
import { runInSlices, wait } from './slices.ts';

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

/**
 * Resolves to null when WebGL2 is unavailable. Rejects when the shaders do not build or the
 * signal aborts. The slow parts run in the background or in short slices, and until they are
 * done the canvas is left as it is.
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

  const releaseCompiled = await compileAhead(gl, vertex, fragment, signal);
  try {
    const attributes = await runInSlices(setupSteps(gl, framing), signal);
    // The build below is the longest single step, so it gets a task of its own.
    await wait(0);
    signal.throwIfAborted();
    return buildSceneRenderer(canvas, gl, framing, grid, attributes);
  } finally {
    releaseCompiled();
  }
}

/** Synchronous, so nothing can change the canvas or the page halfway through. */
function buildSceneRenderer(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  framing: Framing,
  grid: ScatterGrid,
  attributes: ParticleSet,
): SceneRenderer {
  // OGL writes a fixed pixel size into the canvas style; layout belongs to the page.
  const { cssText } = canvas.style;
  const renderer = new Renderer({ canvas, ...CONTEXT_ATTRIBUTES });
  canvas.style.cssText = cssText;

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

  const uniforms = {
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uPointScale: { value: 1 },
    uFocus: { value: [framing.focus.x, framing.focus.y] },
    uStream: { value: framing.stream.map(({ x, y }) => [x, y]) },
    uGrid: { value: texture },
  };

  const program = new Program(renderer.gl, {
    vertex,
    fragment,
    uniforms,
    transparent: true,
    cullFace: false,
    depthTest: false,
    depthWrite: false,
  });

  const releaseProgram = () => {
    gl.deleteShader(program.vertexShader);
    gl.deleteShader(program.fragmentShader);
    program.remove();
    gl.deleteTexture(texture.texture);
  };

  const failure = buildFailure(gl, program);
  if (failure !== null) {
    releaseProgram();
    throw new Error(`Hero scene shaders failed to build: ${failure}`);
  }

  // Points cover each other instead of adding up, so dense areas keep their color and grain.
  // The colors are already premultiplied by the fragment shader.
  program.setBlendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const geometry = new Geometry(renderer.gl, {
    position: { size: 3, data: attributes.position },
    seed: { size: 4, data: attributes.seed },
    kind: { size: 1, data: attributes.kind },
    crest: { size: 1, data: attributes.crest },
  });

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
    // Set directly instead of setSize(), which would override the canvas CSS.
    renderer.width = canvas.width = Math.round(width * pixelRatio);
    renderer.height = canvas.height = Math.round(height * pixelRatio);
    renderer.dpr = 1;
    uniforms.uAspect.value = width / height;
    // Larger screens spread the same points over more area, so each one grows a little.
    const growth = Math.sqrt(Math.sqrt((width * height) / REFERENCE_AREA));
    uniforms.uPointScale.value = pixelRatio * Math.min(Math.max(growth, 1), MAX_POINT_GROWTH);
  };

  resize(canvas.clientWidth, canvas.clientHeight);

  return {
    get pixelRatio() {
      return pixelRatio;
    },
    resize,
    setQuality(level) {
      if (disposed) return;
      quality = level;
      const half = level >= QUALITY.halfParticles;
      geometry.setDrawRange(0, half ? Math.ceil(attributes.count / 2) : attributes.count);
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
      // Unbind only if a newer renderer has not taken over this context.
      if (renderer.gl.renderer === renderer) gl.useProgram(null);
      geometry.remove();
      releaseProgram();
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

  // Sorted so that any first half of the particles covers the whole scene.
  const particles = yield* particleSteps(framing, PARTICLE_SEED);
  const order = evenFirstOrder(particles.count);
  yield;
  const position = reorder(particles.position, 3, order);
  yield;
  const seed = reorder(particles.seed, 4, order);
  yield;
  const kind = reorder(particles.kind, 1, order);
  const crest = reorder(particles.crest, 1, order);
  return { count: particles.count, position, seed, kind, crest };
}
