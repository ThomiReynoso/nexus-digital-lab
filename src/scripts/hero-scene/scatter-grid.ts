/** A position in viewport fractions: (0, 0) is the top left, (1, 1) the bottom right. */
export type Point = { x: number; y: number };

// Distances are in height units (viewport fraction times aspect on the x axis).
const RADIUS = 0.14;
// Target cell velocity: a minimum plus a term that follows cursor speed, capped.
const MIN_STRENGTH = 0.05;
const STRENGTH_PER_SPEED = 0.55;
const MAX_STRENGTH = 2.2;
// Seconds of push a cell accepts. Without it a crawling cursor keeps feeding the same cells.
const REACH_SECONDS = 0.14;
const MOVEMENT_SHARE = 0.5;
const STIFFNESS = 14;
const DAMPING = 6;
const MAX_DT = 0.05;
const MAX_SUBSTEP = 1 / 120;
const MAX_OFFSET = 0.35;
const REST_EPSILON = 0.0001;

/** Damped spring grid that records how far the cursor has scattered each cell. */
export class ScatterGrid {
  readonly cols: number;
  readonly rows: number;
  /** x/y offset per cell in height units, row-major from the top. */
  readonly offsets: Float32Array;
  private readonly velocities: Float32Array;
  private resting = true;

  constructor(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
    this.offsets = new Float32Array(cols * rows * 2);
    this.velocities = new Float32Array(cols * rows * 2);
  }

  /** Idempotent: raises cells to a target velocity instead of adding an impulse per call. */
  push(from: Point, to: Point, aspect: number, dtSeconds: number): void {
    const inputs = [from.x, from.y, to.x, to.y, aspect, dtSeconds];
    if (!inputs.every(Number.isFinite) || aspect <= 0 || dtSeconds <= 0) return;

    const startX = from.x * aspect;
    const moveX = to.x * aspect - startX;
    const moveY = to.y - from.y;
    const length = Math.hypot(moveX, moveY);
    const speed = length / dtSeconds;
    const strength = Math.min(MIN_STRENGTH + STRENGTH_PER_SPEED * speed, MAX_STRENGTH);
    const shareX = length > 0 ? (moveX / length) * MOVEMENT_SHARE : 0;
    const shareY = length > 0 ? (moveY / length) * MOVEMENT_SHARE : 0;

    for (let row = 0; row < this.rows; row++) {
      const y = (row + 0.5) / this.rows;
      for (let col = 0; col < this.cols; col++) {
        const x = ((col + 0.5) / this.cols) * aspect;
        // Nearest point of the segment, so fast movement leaves no gaps.
        const along =
          length > 0
            ? Math.max(0, Math.min(1, ((x - startX) * moveX + (y - from.y) * moveY) / length ** 2))
            : 0;
        const awayX = x - (startX + moveX * along);
        const awayY = y - (from.y + moveY * along);
        const distance = Math.hypot(awayX, awayY);
        if (distance >= RADIUS) continue;

        const radialX = distance > 0 ? awayX / distance : 0;
        const radialY = distance > 0 ? awayY / distance : 0;
        const pushX = radialX + shareX;
        const pushY = radialY + shareY;
        const pushSize = Math.hypot(pushX, pushY);
        if (pushSize === 0) continue;

        const directionX = pushX / pushSize;
        const directionY = pushY / pushSize;
        const i = (row * this.cols + col) * 2;
        const current = this.velocities[i] * directionX + this.velocities[i + 1] * directionY;
        const target = strength * (1 - (distance / RADIUS) ** 2) ** 2;
        const pushed = this.offsets[i] * directionX + this.offsets[i + 1] * directionY;
        const remaining = Math.min(1, Math.max(0, 1 - pushed / (target * REACH_SECONDS)));
        const boost = target * remaining - current;
        if (boost <= 0) continue;

        this.velocities[i] += directionX * boost;
        this.velocities[i + 1] += directionY * boost;
        this.resting = false;
      }
    }
  }

  step(dtSeconds: number): void {
    if (this.resting || !(dtSeconds > 0)) return;
    const dt = Math.min(dtSeconds, MAX_DT);
    const substeps = Math.ceil(dt / MAX_SUBSTEP);
    const h = dt / substeps;
    for (let i = 0; i < substeps; i++) this.integrate(h);
  }

  isResting(): boolean {
    return this.resting;
  }

  private integrate(h: number): void {
    const { offsets, velocities } = this;
    let resting = true;

    for (let i = 0; i < offsets.length; i += 2) {
      let x = offsets[i];
      let y = offsets[i + 1];
      let vx = velocities[i];
      let vy = velocities[i + 1];
      if (x === 0 && y === 0 && vx === 0 && vy === 0) continue;

      vx += (-STIFFNESS * x - DAMPING * vx) * h;
      vy += (-STIFFNESS * y - DAMPING * vy) * h;
      x += vx * h;
      y += vy * h;

      const size = Math.hypot(x, y);
      if (size > MAX_OFFSET) {
        x *= MAX_OFFSET / size;
        y *= MAX_OFFSET / size;
        // Drop the outward velocity so a cell at the limit can return at once.
        const outward = (vx * x + vy * y) / MAX_OFFSET ** 2;
        if (outward > 0) {
          vx -= outward * x;
          vy -= outward * y;
        }
      }

      if (Math.hypot(x, y) < REST_EPSILON && Math.hypot(vx, vy) < REST_EPSILON) {
        x = y = vx = vy = 0;
      } else {
        resting = false;
      }

      offsets[i] = x;
      offsets[i + 1] = y;
      velocities[i] = vx;
      velocities[i + 1] = vy;
    }

    this.resting = resting;
  }
}
