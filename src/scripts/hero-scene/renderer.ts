import { Geometry, Mesh, Program, Renderer, Texture } from 'ogl';

import { createParticles, KIND, ridgeY, type Framing, type ParticleSet } from './layout.ts';
import { cappedPixelRatio, evenFirstOrder, QUALITY, type QualityLevel } from './quality.ts';
import type { ScatterGrid } from './scatter-grid.ts';
import { fragment, vertex } from './shaders.ts';

export interface SceneRenderer {
  /** Size in CSS pixels. The canvas keeps whatever size its CSS gives it. */
  resize(width: number, height: number): void;
  /** Lowers the cost without rebuilding buffers. QUALITY.still is up to the caller. */
  setQuality(level: QualityLevel): void;
  render(timeSeconds: number): void;
  dispose(): void;
}

const PARTICLE_SEED = 7;

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: true,
  premultipliedAlpha: true,
  depth: false,
  stencil: false,
  antialias: false,
};

/** Returns null when WebGL2 is unavailable. Throws when the shaders do not build. */
export function createSceneRenderer(
  canvas: HTMLCanvasElement,
  framing: Framing,
  grid: ScatterGrid,
): SceneRenderer | null {
  // Probed first because OGL silently falls back to WebGL1.
  const gl: WebGL2RenderingContext | null = canvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
  if (!gl) return null;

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
    uPixelRatio: { value: 1 },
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

  // Additive: the colors are already premultiplied by the fragment shader.
  program.setBlendFunc(gl.ONE, gl.ONE);

  const particles = createParticles(framing, PARTICLE_SEED);
  const order = evenFirstOrder(particles.count);
  const attribute = (size: number, data: Float32Array) => ({ size, data: reorder(data, size, order) });
  const geometry = new Geometry(renderer.gl, {
    position: attribute(3, particles.position),
    seed: attribute(4, particles.seed),
    kind: attribute(1, particles.kind),
    crest: attribute(1, crestDistances(framing, particles)),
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

  const resize = (width: number, height: number) => {
    if (disposed || !(width > 0 && height > 0)) return;
    size = { width, height };
    const maxRatio = quality >= QUALITY.onePixelRatio ? 1 : framing.maxPixelRatio;
    const pixelRatio = cappedPixelRatio(width, height, window.devicePixelRatio, maxRatio);
    // Set directly instead of setSize(), which would override the canvas CSS.
    renderer.width = canvas.width = Math.round(width * pixelRatio);
    renderer.height = canvas.height = Math.round(height * pixelRatio);
    renderer.dpr = 1;
    uniforms.uAspect.value = width / height;
    uniforms.uPixelRatio.value = pixelRatio;
  };

  resize(canvas.clientWidth, canvas.clientHeight);

  return {
    resize,
    setQuality(level) {
      if (disposed) return;
      quality = level;
      const half = level >= QUALITY.halfParticles;
      geometry.setDrawRange(0, half ? Math.ceil(particles.count / 2) : particles.count);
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

function reorder(data: Float32Array, size: number, order: Uint32Array): Float32Array {
  const sorted = new Float32Array(data.length);
  order.forEach((from, to) => sorted.set(data.subarray(from * size, (from + 1) * size), to * size));
  return sorted;
}

/** How far each dune particle sits below its ridge; zero for every other kind. */
function crestDistances(framing: Framing, particles: ParticleSet): Float32Array {
  const { count, position, kind } = particles;
  const distances = new Float32Array(count);
  // Dunes are generated ridge by ridge, so each new depth value is the next ridge.
  const ridgeByDepth = new Map<number, number>();

  for (let i = 0; i < count; i++) {
    if (kind[i] !== KIND.dune) continue;
    const [x, y, depth] = position.subarray(i * 3, i * 3 + 3);
    let ridge = ridgeByDepth.get(depth);
    if (ridge === undefined) {
      ridge = ridgeByDepth.size;
      ridgeByDepth.set(depth, ridge);
    }
    distances[i] = y - ridgeY(framing.ridges[ridge], x);
  }

  return distances;
}
