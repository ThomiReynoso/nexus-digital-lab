# Hero Singularity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the home hero background with an interactive particle scene whose points scatter under the cursor and settle back.

**Architecture:** Pure TypeScript modules generate the particle layout and simulate a coarse spring grid. An OGL renderer draws all particles in one draw call and reads the grid as a texture. DOM layers (still image, glow core, canvas, silhouettes, text gradient) are stacked in `Hero.astro`, so the hero is complete without WebGL.

**Tech Stack:** Astro 6, TypeScript, WebGL2 through OGL 1.0.11, Node's built-in test runner.

**Spec:** `docs/superpowers/specs/2026-12-24-hero-singularity-design.md`

## Global Constraints

- Hero copy, buttons and title animation stay unchanged.
- Palette: `#B8A9D9`, `#7B6BB0`, `#B8E8AE`, `#6FCF5A`, on `#0A0A0A`.
- Starting budget: 90,000 particles on desktop, 30,000 on mobile. Mobile is `max-width: 768px`.
- Pixel ratio cap: 2 on desktop, 1.5 on mobile.
- The canvas has `pointer-events: none`. Touch handling never calls `preventDefault`.
- `ogl` is the only new dependency, pinned to `1.0.11` and loaded by dynamic import.
- `public/hero3.webp` stays in the repository.
- Code and comments in English. Conventional commits, with no AI attribution.
- Work on branch `feat/hero-singularity`. Stage only the files each task names: `.atl/`, `pnpm-lock.yaml` and `pnpm-workspace.yaml` were untracked before this work and stay out of the commits.
- Modules tested by Node use erasable TypeScript only (no enums or parameter properties) and `.ts` import extensions.

## Review Focus

1. Returning to a tab after minutes away: the scatter does not explode (Task 1, long-step test).
2. A fast flick across the hero: a continuous wake, not isolated dents (Task 1, segment test).
3. Rotating a phone or resizing across 768px: the scene reframes and stays aligned with the silhouettes (Task 4, browser check).
4. The GPU drops the WebGL context: the still image returns instead of a black hero (Task 4, browser check).
5. Reduced motion switched on mid-visit: the animation stops and the still returns (Task 4, browser check).

## Files

| File | Responsibility |
|---|---|
| `src/scripts/hero-scene/scatter-grid.ts` | Spring grid simulation |
| `src/scripts/hero-scene/layout.ts` | Framings, ridge curves, particle generation |
| `src/scripts/hero-scene/shaders.ts` | GLSL source |
| `src/scripts/hero-scene/renderer.ts` | OGL setup and per-frame drawing |
| `src/scripts/hero-scene/mount.ts` | Input, lifecycle, fallback |
| `tests/hero-scene/*.test.ts` | Tests for the two pure modules |
| `src/components/Hero.astro`, `src/layouts/Layout.astro` | Integration and cleanup |
| `public/hero-singularity-{desktop,mobile}.webp` | Still images |

**Coordinates:** positions are viewport fractions, x to the right and y down, `[0,1]`. Offsets from an anchor use hero-height units, so the glow stays round at any aspect ratio.

---

### Task 1: Scatter grid

**Files:**
- Create: `src/scripts/hero-scene/scatter-grid.ts`
- Create: `tests/hero-scene/scatter-grid.test.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `class ScatterGrid`
  - `constructor(cols: number, rows: number)`
  - `readonly cols: number; readonly rows: number`
  - `readonly offsets: Float32Array`: `cols * rows * 2`, row-major from the top, x/y offsets in height units
  - `push(from: Point, to: Point, aspect: number, dtSeconds: number): void`, with `type Point = { x: number; y: number }` in viewport fractions
  - `step(dtSeconds: number): void`
  - `isResting(): boolean`

- [ ] **Step 1: Create the branch and test script**

Run `git switch -c feat/hero-singularity`. Add `"test": "node --test 'tests/**/*.test.ts'"` to `package.json` scripts.

- [ ] **Step 2: Write the failing tests**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { ScatterGrid } from '../../src/scripts/hero-scene/scatter-grid.ts';

const at = (g: ScatterGrid, x: number, y: number) => {
  const i = (Math.floor(y * g.rows) * g.cols + Math.floor(x * g.cols)) * 2;
  return [g.offsets[i], g.offsets[i + 1]];
};
const peak = (g: ScatterGrid) => Math.max(...g.offsets.map(Math.abs));
const run = (g: ScatterGrid, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) g.step(1 / 60);
};

test('starts at rest', () => {
  assert.equal(new ScatterGrid(64, 36).isResting(), true);
});

test('pushes cells away from the cursor and leaves distant cells alone', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9);
  run(g, 0.1);
  assert.ok(at(g, 0.54, 0.5)[0] > 0);
  assert.ok(at(g, 0.46, 0.5)[0] < 0);
  assert.deepEqual(at(g, 0.05, 0.05), [0, 0]);
});

test('faster movement pushes harder', () => {
  const slow = new ScatterGrid(64, 36);
  const fast = new ScatterGrid(64, 36);
  slow.push({ x: 0.49, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9);
  fast.push({ x: 0.4, y: 0.5 }, { x: 0.5, y: 0.5 }, 16 / 9);
  run(slow, 0.1);
  run(fast, 0.1);
  assert.ok(peak(fast) > peak(slow));
});

test('a fast flick leaves a continuous wake', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }, 16 / 9);
  run(g, 0.1);
  for (let x = 0.15; x < 0.9; x += 0.05) {
    assert.ok(Math.hypot(...at(g, x, 0.55)) > 0, `no wake at ${x}`);
  }
});

test('settles back to rest', () => {
  const g = new ScatterGrid(64, 36);
  g.push({ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.5 }, 16 / 9);
  run(g, 5);
  assert.equal(g.isResting(), true);
  assert.equal(peak(g), 0);
});

test('stays bounded under constant input and after a long pause', () => {
  const g = new ScatterGrid(64, 36);
  for (let i = 0; i < 600; i++) {
    g.push({ x: 0.45, y: 0.5 }, { x: 0.55, y: 0.5 }, 16 / 9);
    g.step(1 / 60);
  }
  assert.ok(peak(g) <= 0.35);
  g.step(300);
  assert.ok(Number.isFinite(peak(g)) && peak(g) <= 0.35);
});
```

- [ ] **Step 3: Run `pnpm test`.** Expected: FAIL, module not found.

- [ ] **Step 4: Implement `ScatterGrid`**

`push` adds velocity to cells within 0.16 height units of the `from`-`to` segment, using a smooth falloff. Direction is radial from the nearest segment point plus a share of the movement direction. Speed is segment length over `dtSeconds`. Each cell velocity along its push direction is raised to a speed-based target with a floor, never accumulated per call. (The tests above predate `dtSeconds`; the committed test file is authoritative.) `step` clamps `dtSeconds` to 0.05, integrates in substeps of at most 1/120 s with stiffness 28 and damping 7, limits each offset vector to 0.35, and snaps cells below 0.0001 in offset and velocity to zero.

- [ ] **Step 5: Run `pnpm test`.** Expected: 6 passing.

- [ ] **Step 6: Commit** the three files with the spec and this plan: `feat: add scatter grid for hero particles`

---

### Task 2: Particle layout

**Files:**
- Create: `src/scripts/hero-scene/layout.ts`
- Create: `tests/hero-scene/layout.test.ts`

**Interfaces:**
- Produces:
  - `type FramingName = 'desktop' | 'mobile'`
  - `interface Framing { count: number; maxPixelRatio: number; focus: Point; stream: [Point, Point, Point, Point]; ridges: Point[][] }`
  - `const FRAMINGS: Record<FramingName, Framing>`
  - `const KIND = { dune: 0, stream: 1, glow: 2, star: 3 } as const`
  - `ridgeY(ridge: Point[], x: number): number`
  - `interface ParticleSet { count: number; position: Float32Array; seed: Float32Array; kind: Float32Array }`: `position` is x, y, depth; `seed` is four values in `[0,1)`; `kind` is one value
  - `createParticles(framing: Framing, randomSeed: number): ParticleSet`

Import `Point` from `scatter-grid.ts`.

**Scene values** (desktop traced from the reference image):

| | Desktop | Mobile |
|---|---|---|
| `count` / `maxPixelRatio` | 90000 / 2 | 30000 / 1.5 |
| `focus` | (0.81, 0.86) | (0.5, 0.86) |
| `stream` | (0.97,-0.05) (0.86,0.30) (0.66,0.62) (0.80,0.84) | (0.95,-0.05) (0.90,0.35) (0.20,0.62) (0.49,0.84) |
| Back ridge | (0,.365) (.1,.39) (.3,.54) (.5,.76) (.78,.87) (1,.90) | (0,.68) (.2,.72) (.5,.85) (1,.88) |
| Middle ridge | (0,.77) (.15,.735) (.3,.725) (.5,.78) (.75,.865) (1,.815) | (0,.82) (.3,.83) (.6,.89) (1,.83) |
| Front ridge | (0,.89) (.25,.845) (.5,.885) (.85,.885) (1,.895) | (0,.92) (.4,.90) (1,.93) |

- [ ] **Step 1: Write the failing tests**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAMINGS, KIND, createParticles, ridgeY } from '../../src/scripts/hero-scene/layout.ts';

for (const [name, framing] of Object.entries(FRAMINGS)) {
  const set = createParticles(framing, 7);
  const indices = Array.from({ length: set.count }, (_, i) => i);
  const ofKind = (kind: number) => indices.filter((i) => set.kind[i] === kind);

  test(`${name}: buffers match the particle budget`, () => {
    assert.equal(set.count, framing.count);
    assert.equal(set.position.length, set.count * 3);
    assert.equal(set.seed.length, set.count * 4);
    assert.equal(set.kind.length, set.count);
    assert.ok(set.position.every(Number.isFinite));
  });

  test(`${name}: every kind is present and stars stay sparse`, () => {
    for (const kind of Object.values(KIND)) assert.ok(ofKind(kind).length > 0);
    assert.ok(ofKind(KIND.star).length < set.count * 0.03);
  });

  test(`${name}: dunes stay below the highest ridge`, () => {
    for (const i of ofKind(KIND.dune)) {
      const x = set.position[i * 3];
      const top = Math.min(...framing.ridges.map((r) => ridgeY(r, x)));
      assert.ok(set.position[i * 3 + 1] >= top - 0.002);
    }
  });

  test(`${name}: the same seed gives the same scene`, () => {
    assert.deepEqual(createParticles(framing, 7).position, set.position);
  });
}

test('ridge curves pass through their points and clamp outside them', () => {
  const ridge = FRAMINGS.desktop.ridges[0];
  assert.ok(Math.abs(ridgeY(ridge, 0.3) - 0.54) < 1e-6);
  assert.equal(ridgeY(ridge, -1), ridge[0].y);
  assert.equal(ridgeY(ridge, 2), ridge.at(-1)!.y);
});
```

- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL, module not found.

- [ ] **Step 3: Implement `layout.ts`**

Use a seeded generator (mulberry32) and monotone cubic interpolation for `ridgeY`, so curves are smooth and never overshoot. Split the budget: 62% dunes, 24% stream, 12% glow, 2% stars.
  - Dunes: divide evenly across ridges, on jittered rows that tighten toward the crest. Depth is 0.2, 0.5 and 0.9 from back to front.
  - Stream and glow: store the framing's `focus` as position. The shader places them from `seed`.
  - Stars: uniform over the upper 85% of the hero, depth 0.

- [ ] **Step 4: Run `pnpm test`.** Expected: all passing.

- [ ] **Step 5: Commit** `feat: add hero particle layout`

---

### Task 3: Renderer and shaders

**Files:**
- Create: `src/scripts/hero-scene/shaders.ts`, `src/scripts/hero-scene/renderer.ts`
- Modify: `package.json` (via `pnpm add -E ogl@1.0.11`)

**Interfaces:**
- Consumes: `ScatterGrid`, `Framing`, `createParticles`
- Produces:
  - `interface SceneRenderer { resize(width: number, height: number): void; render(timeSeconds: number): void; dispose(): void }`
  - `createSceneRenderer(canvas: HTMLCanvasElement, framing: Framing, grid: ScatterGrid): SceneRenderer | null`, returning `null` without WebGL2
  - `vertex` and `fragment` strings from `shaders.ts`

- [ ] **Step 1: Install OGL.** Confirm `package.json` shows `"ogl": "1.0.11"`.

- [ ] **Step 2: Write the shaders**

  - Dunes: vertical undulation of at most 0.006, phased by x and depth. Lilac, brighter at the crest and within 0.35 height units of `focus`.
  - Stream: `t = fract(seed.x + time * 0.03)` along the Bezier. Spread perpendicular to the curve is `0.10 * pow(1 - t, 1.5) + 0.004`. Color moves from `#7B6BB0` through `#B8A9D9` to white over the last 20%. Alpha fades at both ends to hide the loop.
  - Glow: polar distribution around `focus`, denser at the center, reaching 0.38 height units. `#B8E8AE` to `#6FCF5A` outward, with a 6-second pulse.
  - Stars: twinkle through alpha only.
  - Scatter: sample the grid at the particle's resting screen position and multiply by `mix(0.35, 1.6, seed.w)`, with a random rotation of up to 0.9 radians. Skip stars.
  - Points: 1 to 2.6 CSS pixels by depth and seed, multiplied by pixel ratio, drawn as soft discs.

- [ ] **Step 3: Implement `createSceneRenderer`**

One `POINTS` mesh, transparent canvas with premultiplied alpha, additive blending, no depth test. Upload the grid as an `RG16F` texture with linear filtering and clamped edges, only on frames where it changed, including the frame where it reaches rest. Cap pixel ratio with `framing.maxPixelRatio`. Throw on shader compile or link failure, with the GL log in the message.

- [ ] **Step 4: Check types and build**

Run `pnpm dlx @astrojs/check --root .` if it runs without adding dependencies, then `pnpm build`. Expected: no errors in `src/scripts/hero-scene/`, and the build completes.

- [ ] **Step 5: Commit** `feat: add hero scene renderer`

---

### Task 4: Mount and integrate

**Files:**
- Create: `src/scripts/hero-scene/mount.ts`
- Modify: `src/components/Hero.astro`
- Modify: `src/layouts/Layout.astro` (hero parallax near line 602, hero image mouse parallax near line 727)

**Interfaces:**
- Consumes: `ScatterGrid`, `FRAMINGS`, `createSceneRenderer`
- Produces: `mountHeroScene(hero: HTMLElement, canvas: HTMLCanvasElement): () => void`, which returns a cleanup function. The hero has `data-scene="live"` only while the canvas is showing frames.

- [ ] **Step 1: Build the DOM layers in `Hero.astro`**

Replace the background wrapper, overlay and both blobs. All layers are decorative (`aria-hidden="true"`, no pointer events), bottom to top:
  1. `<picture class="hero-still">` with the mobile and desktop WebP files
  2. `.hero-core`, a white-green radial gradient centered on the focus
  3. `<canvas class="hero-canvas">`
  4. `.hero-figures`, an inline SVG of two solid black figures with long shadows toward the lower left, standing at the focus, about 7% of hero height
  5. `.hero-shade`, the readability gradient: from the left on desktop, behind the text block on mobile

Pass both focus points from `FRAMINGS` into CSS variables with `define:vars`, so DOM and canvas share one source. With `data-scene="live"`, the canvas fades in and the still fades out over 0.8 s. On mobile, set `min-height: 100svh` and reserve bottom padding of `34svh` so the text clears the figures.

- [ ] **Step 2: Remove the old effects**

Remove blob CSS, the blob entrance tween and the blob mouse handler from `Hero.astro`, and both parallax blocks from `Layout.astro`. Run `rg -n "blob-1|blob-2|hero-blob|hero-bg|hero3" src`. Expected: no matches.

- [ ] **Step 3: Implement `mountHeroScene`**

  - Load `renderer.ts` by dynamic import, once the browser is idle.
  - Listen for `pointermove` and `pointerdown` on `hero` with passive listeners. Once per animation frame, push from the last pushed point to the latest one with the elapsed time, skip the push when the pointer has not moved, and reset the previous point on `pointerleave`, `pointerup` for touch, and `pointercancel`.
  - Use a 64x36 grid on desktop and 36x64 on mobile.
  - Run frames only while the hero intersects the viewport and the document is visible.
  - Resize with `ResizeObserver`. Rebuild the renderer when the 768px media query changes.
  - On `webglcontextlost`, a renderer error or reduced motion, stop and remove `data-scene`. Log renderer errors with `console.warn`. Call `preventDefault()` on the `webglcontextlost` event, because the browser never fires `webglcontextrestored` without it. Restart on `webglcontextrestored` with a fully rebuilt renderer, or when reduced motion is switched off.

- [ ] **Step 3a: Keep the scene light**

  - Cap rendering at 60 frames per second on faster screens, and at 30 while the pointer is idle and the grid is resting.
  - Cap the drawing buffer at 3.7 million pixels by lowering the pixel ratio, so 4K screens do not multiply the work. Implement as `cappedPixelRatio(width: number, height: number, deviceRatio: number, maxRatio: number): number` in `src/scripts/hero-scene/quality.ts`, with Node tests in `tests/hero-scene/quality.test.ts`.
  - If the median frame interval over 60 active 60 fps frames exceeds 24 ms, step quality down: pixel ratio 1, then half the particles, then stop and show the still. Never step back up during a visit. Put the decision in `quality.ts` as a pure, tested `class QualityGovernor { sample(intervalMs: number): 0 | 1 | 2 | 3; reset(): void }`, where `reset` clears samples and keeps the level. Call it after pauses and frame-rate changes.
  - Do not start the scene, or download OGL, when `navigator.connection.saveData` is true.
  - `SceneRenderer` may gain a quality setter; halving particles must not rebuild buffers.

- [ ] **Step 3b: Protect SEO and loading**

  - The headline, copy and links stay as server-rendered HTML. Metadata, headings and structured data do not change.
  - The still has explicit dimensions, `fetchpriority="high"` and no lazy loading. Every layer is absolutely positioned, so nothing shifts.
  - The scene chunk is requested only after the window `load` event and an idle callback, and OGL is absent from the initial page scripts.

- [ ] **Step 4: Check in the browser** with `pnpm dev`, at 1440x900 and 390x844

  - Moving across dunes, stream and glow scatters points, which then settle. Silhouettes stay sharp.
  - Scatter follows the cursor position and works behind the text. Both buttons still click.
  - Resizing across 768px keeps glow and silhouettes aligned.
  - `canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()` brings back the still layer; `restoreContext()` on the same extension object resumes the scene.
  - Emulating reduced motion mid-visit stops the scene and shows the still layer.
  - The console has no errors other than the missing WebP files, which Task 5 creates.

- [ ] **Step 5: Run `pnpm test && pnpm build`.** Expected: tests pass and the build completes.

- [ ] **Step 6: Commit** `feat: replace hero background with particle scene`

---

### Task 5: Tune, export stills, verify

**Files:**
- Create: `public/hero-singularity-desktop.webp`, `public/hero-singularity-mobile.webp`
- Modify: tuning values in `src/scripts/hero-scene/` and `src/components/Hero.astro`

- [ ] **Step 1: Compare with the reference** at 1316x740

Tune until the ridges, stream curve, glow and figures match the composition, and the title stays clearly readable over its shaded area. Report any changed starting value.

- [ ] **Step 2: Measure performance**

Sample `requestAnimationFrame` intervals for 10 seconds while moving the pointer. Target: median at or under 17 ms on desktop. If it misses, reduce `count` before any other setting. Report that phone performance is unverified until it is tried on a real phone.

- [ ] **Step 2a: Compare against `main`**

Run Lighthouse on production builds of `main` and this branch, mobile and desktop, median of three runs each. After Step 3 creates the stills, this branch must not be worse than `main` in SEO score or CLS, and LCP and total blocking time must be within 5%. Also compare the text and head metadata of the two built `index.html` files: they must be identical. Report JS heap and transferred bytes for both. Build `main` in a temporary `git worktree` under the scratchpad and remove it afterwards.

- [ ] **Step 3: Export the stills**

Capture only the canvas layer over `#0A0A0A`, at rest, with a browser screenshot at 1920x1080 and at 390x844 with pixel ratio 2. Convert with the installed `sharp` to WebP, quality 78. Each file must be under 400 KB. The core and figures stay out because the DOM draws them.

- [ ] **Step 4: Verify the finished page**

Repeat the Task 4 browser checks. Also confirm that both stills load, the change from still to live shows no visible jump, the page scrolls by touch over the hero, and `/asistente` and `/portfolio-contenido` look unchanged.

- [ ] **Step 5: Run `pnpm test && pnpm build`.** Expected: tests pass and the build completes.

- [ ] **Step 6: Commit** `feat: add hero scene stills and tune particles`
