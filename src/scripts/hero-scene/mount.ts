import { FRAMINGS, type FramingName } from './layout.ts';
import {
  FRAME_RATE,
  planFrame,
  QUALITY,
  QualityGovernor,
  type FrameClock,
  type QualityLevel,
} from './quality.ts';
import type { createSceneRenderer, SceneRenderer } from './renderer.ts';
import { ScatterGrid, type Point } from './scatter-grid.ts';

interface GridSize {
  cols: number;
  rows: number;
}

interface NetworkInformation {
  saveData?: boolean;
}

interface NetworkNavigator extends Navigator {
  connection?: NetworkInformation;
}

const MOBILE_QUERY = '(max-width: 768px)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const GRID: Record<FramingName, GridSize> = {
  desktop: { cols: 64, rows: 36 },
  mobile: { cols: 36, rows: 64 },
};

// How long the pointer counts as active after it last moved.
const POINTER_ACTIVE_MS = 500;
const MAX_FRAME_SECONDS = 0.1;
const SETTLE_STEP_SECONDS = 0.05;
const IDLE_TIMEOUT_MS = 2000;
// The canvas fades out over 0.8 s in Hero.astro. The margin covers a late transition start.
const FREE_BUFFER_MS = 900;

/**
 * Runs the particle scene on the canvas and marks the hero with data-scene="live" while
 * the canvas shows it. Returns a cleanup function.
 */
export function mountHeroScene(hero: HTMLElement, canvas: HTMLCanvasElement): () => void {
  // Data saving visitors keep the still image and never download the renderer.
  if ((navigator as NetworkNavigator).connection?.saveData) return () => {};

  const mobile = window.matchMedia(MOBILE_QUERY);
  const reducedMotion = window.matchMedia(REDUCED_MOTION_QUERY);
  const governor = new QualityGovernor();
  const listeners = new AbortController();

  let createRenderer: typeof createSceneRenderer | null = null;
  let renderer: SceneRenderer | null = null;
  let grid: ScatterGrid | null = null;
  let quality: QualityLevel = QUALITY.full;
  let pageReady = false;
  let loading = false;
  let building: AbortController | null = null;
  let visible = false;
  let contextLost = false;
  let failed = false;
  let disposed = false;

  let frame: number | null = null;
  let elapsed = 0;
  let clock: FrameClock = { rate: FRAME_RATE.active, lastRender: null, nextDue: 0 };
  let freeBufferTimer: ReturnType<typeof setTimeout> | undefined;

  // Latest pointer position in client pixels, and the last pushed one in canvas fractions.
  let pointer = { x: 0, y: 0 };
  let previous: Point | null = null;
  let moved = false;
  let strokeEnded = false;
  let movedAt = -Infinity;
  let pushedAt = 0;

  const resetPointer = () => {
    previous = null;
    moved = false;
    strokeEnded = false;
    movedAt = -Infinity;
  };

  const stopFrames = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    clock = { ...clock, lastRender: null };
  };

  const release = () => {
    building?.abort();
    building = null;
    stopFrames();
    resetPointer();
    renderer?.dispose();
    renderer = null;
    grid = null;
  };

  /** The faded canvas keeps its last image, and with it several megabytes of GPU memory. */
  const freeBufferAfterFade = () => {
    freeBufferTimer ??= setTimeout(() => {
      freeBufferTimer = undefined;
      canvas.width = canvas.height = 1;
    }, FREE_BUFFER_MS);
  };

  const keepBuffer = () => {
    clearTimeout(freeBufferTimer);
    freeBufferTimer = undefined;
  };

  const stop = () => {
    release();
    delete hero.dataset.scene;
    freeBufferAfterFade();
  };

  /** The loss event arrives in a later task, so the renderer can fail before it. */
  const contextIsLost = () =>
    createRenderer !== null && canvas.getContext('webgl2')?.isContextLost() === true;

  const fail = (error: unknown) => {
    if (contextIsLost()) {
      // Not a defect of the scene: webglcontextrestored starts it again.
      contextLost = true;
      stop();
      return;
    }
    console.warn('Hero scene stopped:', error);
    failed = true;
    stop();
  };

  /** Keeps the renderer, but drops the scatter so it does not resume halfway through. */
  const pause = () => {
    if (frame === null) return;
    stopFrames();
    resetPointer();
    while (grid && !grid.isResting()) grid.step(SETTLE_STEP_SECONDS);
  };

  const pushPointer = (activeGrid: ScatterGrid, now: number) => {
    if (!moved) return;
    moved = false;
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const point = {
        x: (pointer.x - rect.left) / rect.width,
        y: (pointer.y - rect.top) / rect.height,
      };
      const seconds = previous ? (now - pushedAt) / 1000 : 1 / FRAME_RATE.active;
      activeGrid.push(previous ?? point, point, rect.width / rect.height, seconds);
      previous = point;
      pushedAt = now;
    }
    if (strokeEnded) previous = null;
    strokeEnded = false;
  };

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    if (!renderer || !grid) return;

    const active = moved || !grid.isResting() || now - movedAt < POINTER_ACTIVE_MS;
    const plan = planFrame(clock, now, active);
    clock = plan.clock;
    if (plan.rateChanged) governor.reset();
    if (!plan.render) return;
    const seconds = Math.min(plan.intervalMs / 1000, MAX_FRAME_SECONDS);

    try {
      pushPointer(grid, now);
      grid.step(seconds);
      elapsed += seconds;
      renderer.render(elapsed);

      if (!plan.sampled) return;
      const level = governor.sample(plan.intervalMs, clock.rate, renderer.pixelRatio);
      if (level === quality) return;
      quality = level;
      if (level === QUALITY.still) {
        stop();
        return;
      }
      renderer.setQuality(level);
      renderer.render(elapsed);
    } catch (error) {
      fail(error);
    }
  };

  const startFrames = () => {
    if (frame !== null) return;
    governor.reset();
    frame = requestAnimationFrame(tick);
  };

  const hasSize = () => canvas.clientWidth > 0 && canvas.clientHeight > 0;

  /**
   * Builds the renderer and draws its first frame. The page can change while this waits, so
   * release() aborts it, and nothing of an aborted build reaches the scene.
   */
  const build = async (create: typeof createSceneRenderer) => {
    // A renderer built on a canvas without size would draw distorted.
    if (building || !hasSize()) return;
    const attempt = new AbortController();
    building = attempt;
    keepBuffer();
    const name: FramingName = mobile.matches ? 'mobile' : 'desktop';
    try {
      const builtGrid = new ScatterGrid(GRID[name].cols, GRID[name].rows);
      const built = await create(canvas, FRAMINGS[name], builtGrid, attempt.signal);
      if (attempt.signal.aborted) {
        built?.dispose();
        return;
      }
      building = null;
      renderer = built;
      grid = builtGrid;
      if (!built) {
        // WebGL2 is unavailable.
        failed = true;
        stop();
        return;
      }
      if (!hasSize()) {
        // The resize observer starts over once there is a size again.
        stop();
        return;
      }
      built.setQuality(quality);
      built.resize(canvas.clientWidth, canvas.clientHeight);
      built.render(elapsed);
      // Drawing on a lost context fails silently, and the loss event may still be on its way.
      if (contextIsLost()) throw new Error('The WebGL context was lost before the first frame');
      hero.dataset.scene = 'live';
      sync();
    } catch (error) {
      if (attempt.signal.aborted) return;
      building = null;
      fail(error);
    }
  };

  const load = async () => {
    if (loading) return;
    loading = true;
    try {
      // Dynamic, so OGL stays out of the initial page scripts.
      createRenderer = (await import('./renderer.ts')).createSceneRenderer;
    } catch (error) {
      fail(error);
    }
    loading = false;
    sync();
  };

  /** Brings the scene in line with everything that can start, pause or stop it. */
  function sync(): void {
    const allowed =
      !disposed && !failed && !contextLost && !reducedMotion.matches && quality < QUALITY.still;
    if (!allowed) {
      stop();
      return;
    }
    if (!pageReady || !visible || document.hidden) {
      pause();
      return;
    }
    if (!createRenderer) {
      void load();
      return;
    }
    if (renderer) startFrames();
    else void build(createRenderer);
  }

  const onPointer = (event: PointerEvent) => {
    if (frame === null) return;
    pointer = { x: event.clientX, y: event.clientY };
    moved = true;
    strokeEnded = false;
    movedAt = performance.now();
  };

  // A tap can end before its frame runs, so the pending push still happens.
  const endStroke = () => {
    if (moved) strokeEnded = true;
    else previous = null;
  };

  const { signal } = listeners;
  const passive = { passive: true, signal };
  hero.addEventListener('pointermove', onPointer, passive);
  hero.addEventListener('pointerdown', onPointer, passive);
  hero.addEventListener('pointerleave', endStroke, passive);
  hero.addEventListener('pointercancel', endStroke, passive);
  hero.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerType === 'touch') endStroke();
    },
    passive,
  );

  canvas.addEventListener(
    'webglcontextlost',
    (event) => {
      // Without this the browser never restores the context.
      event.preventDefault();
      contextLost = true;
      sync();
    },
    { signal },
  );
  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      contextLost = false;
      failed = false;
      sync();
    },
    { signal },
  );

  reducedMotion.addEventListener(
    'change',
    () => {
      if (!reducedMotion.matches) failed = false;
      sync();
    },
    { signal },
  );
  mobile.addEventListener(
    'change',
    () => {
      // data-scene stays on so the still does not flash while the renderer is rebuilt.
      release();
      sync();
      // Off screen nothing is rebuilt yet, so the old image must not stay in memory.
      if (!building) stop();
    },
    { signal },
  );
  document.addEventListener('visibilitychange', sync, { signal });

  const resizeObserver = new ResizeObserver(() => {
    if (!renderer) {
      sync();
      return;
    }
    try {
      renderer.resize(canvas.clientWidth, canvas.clientHeight);
      // Resizing clears the canvas, so draw again before it is painted.
      renderer.render(elapsed);
    } catch (error) {
      fail(error);
    }
  });
  resizeObserver.observe(canvas);

  const intersectionObserver = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting;
    sync();
  });
  intersectionObserver.observe(hero);

  const whenIdle = () => {
    const ready = () => {
      pageReady = true;
      sync();
    };
    if ('requestIdleCallback' in window) {
      requestIdleCallback(ready, { timeout: IDLE_TIMEOUT_MS });
    } else {
      setTimeout(ready, 200);
    }
  };
  if (document.readyState === 'complete') whenIdle();
  else window.addEventListener('load', whenIdle, { once: true, signal });

  return () => {
    disposed = true;
    listeners.abort();
    resizeObserver.disconnect();
    intersectionObserver.disconnect();
    stop();
  };
}
