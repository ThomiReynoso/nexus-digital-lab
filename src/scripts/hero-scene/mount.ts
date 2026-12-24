import { FRAMINGS } from './layout.ts';
import { QUALITY, QualityGovernor, type QualityLevel } from './quality.ts';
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
const GRID: Record<'desktop' | 'mobile', GridSize> = {
  desktop: { cols: 64, rows: 36 },
  mobile: { cols: 36, rows: 64 },
};

const ACTIVE_FPS = 60;
const IDLE_FPS = 30;
// How long the pointer counts as active after it last moved.
const POINTER_ACTIVE_MS = 500;
// Lets a frame through when the display refreshes slightly before it is due.
const FRAME_TOLERANCE_MS = 2;
const MAX_FRAME_SECONDS = 0.1;
const SETTLE_STEP_SECONDS = 0.05;
const IDLE_TIMEOUT_MS = 2000;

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
  let visible = false;
  let contextLost = false;
  let failed = false;
  let disposed = false;

  let frame: number | null = null;
  let elapsed = 0;
  let lastRender: number | null = null;
  let nextDue = 0;
  let frameRate = ACTIVE_FPS;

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
    lastRender = null;
  };

  const release = () => {
    stopFrames();
    resetPointer();
    renderer?.dispose();
    renderer = null;
    grid = null;
  };

  const stop = () => {
    release();
    delete hero.dataset.scene;
  };

  const fail = (error: unknown) => {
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
      const seconds = previous ? (now - pushedAt) / 1000 : 1 / ACTIVE_FPS;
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
    const target = active ? ACTIVE_FPS : IDLE_FPS;
    const rateChanged = target !== frameRate;
    if (rateChanged) {
      frameRate = target;
      governor.reset();
      // Leaving idle must not wait for the slower schedule.
      if (active) nextDue = now;
    }
    if (lastRender !== null && now < nextDue - FRAME_TOLERANCE_MS) return;

    const interval = lastRender === null ? 0 : now - lastRender;
    const seconds = Math.min(interval / 1000, MAX_FRAME_SECONDS);
    lastRender = now;
    nextDue += 1000 / target;
    if (nextDue <= now) nextDue = now + 1000 / target;

    try {
      pushPointer(grid, now);
      grid.step(seconds);
      elapsed += seconds;
      renderer.render(elapsed);

      if (target !== ACTIVE_FPS || rateChanged || interval === 0) return;
      const level = governor.sample(interval);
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

  /** Builds the renderer and draws its first frame. */
  const build = (create: typeof createSceneRenderer) => {
    // A renderer built on a canvas without size would draw distorted.
    if (!(canvas.clientWidth > 0 && canvas.clientHeight > 0)) return;
    const name = mobile.matches ? 'mobile' : 'desktop';
    try {
      grid = new ScatterGrid(GRID[name].cols, GRID[name].rows);
      renderer = create(canvas, FRAMINGS[name], grid);
      if (!renderer) {
        // WebGL2 is unavailable.
        failed = true;
        stop();
        return;
      }
      renderer.setQuality(quality);
      renderer.resize(canvas.clientWidth, canvas.clientHeight);
      renderer.render(elapsed);
      hero.dataset.scene = 'live';
    } catch (error) {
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
    if (!renderer) build(createRenderer);
    if (renderer) startFrames();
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
      if (!renderer) delete hero.dataset.scene;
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
