/** Largest drawing buffer the scene renders, so 4K screens do not multiply the work. */
export const MAX_DRAWING_PIXELS = 3_700_000;

/** Ordered steps down. Each level keeps the reductions of the ones before it. */
export const QUALITY = { full: 0, halfParticles: 1, onePixelRatio: 2, still: 3 } as const;

export type QualityLevel = (typeof QUALITY)[keyof typeof QUALITY];

/** Frames per second while the pointer plays with the scene, and the rest of the time. */
export const FRAME_RATE = { active: 60, idle: 30 } as const;

export type FrameRate = (typeof FRAME_RATE)[keyof typeof FRAME_RATE];

const SAMPLE_FRAMES = 60;
// Between the two and three refreshes that a frame takes at 30 and 20 fps on a 60 Hz display.
const BELOW_30_FPS_MS = 42;
// An idle frame normally takes 33 ms, so it needs its own limit.
const SLOW_FRAME_MS: Record<FrameRate, number> = {
  [FRAME_RATE.active]: 24,
  [FRAME_RATE.idle]: BELOW_30_FPS_MS,
};
// Lets a frame through when the display refreshes slightly before it is due.
const FRAME_TOLERANCE_MS = 2;

export interface FrameClock {
  rate: FrameRate;
  /** Time of the last rendered frame, or null before the first one. */
  lastRender: number | null;
  nextDue: number;
}

export interface FramePlan {
  clock: FrameClock;
  render: boolean;
  rateChanged: boolean;
  /** Time since the last rendered frame; zero when there is none. */
  intervalMs: number;
  /** Whether the interval says something about how fast this device renders. */
  sampled: boolean;
}

/** Decides whether an animation frame renders and whether its interval is measured. */
export function planFrame(clock: FrameClock, now: number, active: boolean): FramePlan {
  const { lastRender } = clock;
  const rate = active ? FRAME_RATE.active : FRAME_RATE.idle;
  const rateChanged = rate !== clock.rate;
  // Leaving idle must not wait for the slower schedule.
  const due = rateChanged && active ? now : clock.nextDue;
  const intervalMs = lastRender === null ? 0 : now - lastRender;

  if (lastRender !== null && now < due - FRAME_TOLERANCE_MS) {
    const waiting = { rate, lastRender, nextDue: due };
    return { clock: waiting, render: false, rateChanged, intervalMs, sampled: false };
  }

  const frameMs = 1000 / rate;
  const nextDue = due + frameMs > now ? due + frameMs : now + frameMs;
  return {
    clock: { rate, lastRender: now, nextDue },
    render: true,
    rateChanged,
    intervalMs,
    sampled: !rateChanged && intervalMs > 0,
  };
}

export function cappedPixelRatio(
  width: number,
  height: number,
  deviceRatio: number,
  maxRatio: number,
): number {
  const ratio = Math.min(deviceRatio || 1, maxRatio);
  const area = width * height;
  return area > 0 ? Math.min(ratio, Math.sqrt(MAX_DRAWING_PIXELS / area)) : ratio;
}

/** Steps quality down when frames stay slow. It never steps back up. */
export class QualityGovernor {
  private level: QualityLevel = QUALITY.full;
  private samples: number[] = [];
  private rate: FrameRate = FRAME_RATE.active;

  /** Takes one frame interval, and the pixel ratio the scene is drawn at. */
  sample(intervalMs: number, rate: FrameRate, pixelRatio: number): QualityLevel {
    // The two rates have different limits, so one window never mixes them.
    if (rate !== this.rate) this.reset();
    this.rate = rate;
    this.samples.push(intervalMs);
    if (this.samples.length < SAMPLE_FRAMES) return this.level;

    const sorted = this.samples.sort((a, b) => a - b);
    const median = (sorted[SAMPLE_FRAMES / 2 - 1] + sorted[SAMPLE_FRAMES / 2]) / 2;
    const next = stepDown(this.level, pixelRatio);
    // Battery savers cap displays at 30 fps. That costs particles, but it is no reason to
    // blur the scene or to give it up.
    const limit = next === QUALITY.halfParticles ? SLOW_FRAME_MS[rate] : BELOW_30_FPS_MS;
    if (median > limit) this.level = next;
    this.reset();
    return this.level;
  }

  /** Drops the collected frames and keeps the level. */
  reset(): void {
    this.samples = [];
  }
}

/** The next level that makes a difference at the given pixel ratio. */
function stepDown(level: QualityLevel, pixelRatio: number): QualityLevel {
  switch (level) {
    case QUALITY.full:
      return QUALITY.halfParticles;
    case QUALITY.halfParticles:
      return pixelRatio > 1 ? QUALITY.onePixelRatio : QUALITY.still;
    default:
      return QUALITY.still;
  }
}

/** Even indices first, so drawing only one of the halves still covers every group evenly. */
export function evenFirstOrder(count: number): Uint32Array {
  const order = new Uint32Array(count);
  const evens = Math.ceil(count / 2);
  for (let i = 0; i < count; i++) order[i] = i < evens ? i * 2 : (i - evens) * 2 + 1;
  return order;
}

/**
 * Copies items of the given size into the order, followed by the tail as it is.
 * Plain loops: this runs while the page starts.
 */
export function reorder(
  data: Float32Array,
  size: number,
  order: Uint32Array,
  tail: Float32Array = new Float32Array(0),
): Float32Array {
  const sorted = new Float32Array(data.length + tail.length);
  let to = 0;
  for (let i = 0; i < order.length; i++) {
    const from = order[i] * size;
    for (let j = 0; j < size; j++) sorted[to++] = data[from + j];
  }
  sorted.set(tail, to);
  return sorted;
}
