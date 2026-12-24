/** Largest drawing buffer the scene renders, so 4K screens do not multiply the work. */
export const MAX_DRAWING_PIXELS = 3_700_000;

/** Ordered steps down. Each level keeps the reductions of the ones before it. */
export const QUALITY = { full: 0, onePixelRatio: 1, halfParticles: 2, still: 3 } as const;

export type QualityLevel = (typeof QUALITY)[keyof typeof QUALITY];

const SAMPLE_FRAMES = 60;
const SLOW_FRAME_MS = 24;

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

  sample(intervalMs: number): QualityLevel {
    this.samples.push(intervalMs);
    if (this.samples.length < SAMPLE_FRAMES) return this.level;

    const sorted = this.samples.sort((a, b) => a - b);
    const median = (sorted[SAMPLE_FRAMES / 2 - 1] + sorted[SAMPLE_FRAMES / 2]) / 2;
    if (median > SLOW_FRAME_MS && this.level < QUALITY.still) {
      this.level = (this.level + 1) as QualityLevel;
    }
    this.reset();
    return this.level;
  }

  /** Drops the collected frames and keeps the level. */
  reset(): void {
    this.samples = [];
  }
}

/** Even indices first, so drawing only the first half still covers every group evenly. */
export function evenFirstOrder(count: number): Uint32Array {
  const order = new Uint32Array(count);
  const evens = Math.ceil(count / 2);
  for (let i = 0; i < count; i++) order[i] = i < evens ? i * 2 : (i - evens) * 2 + 1;
  return order;
}
