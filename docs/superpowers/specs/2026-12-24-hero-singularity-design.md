# Hero "Singularity": interactive particle scene

Status: approved, with performance and SEO requirements added at the user's request

## Intent

Replace the hero background of the Calax home page with a galactic scene that represents the singularity: lilac particle dunes, a lilac stream falling into a green-white glow, and two silhouettes in front of it, who are the two founders. Particles scatter under the cursor, in the spirit of the cube on vercel.com/sandbox.

## Goals

- Match the composition of the reference image: dunes from the left, glow and silhouettes at the lower right, stream curving up to the top right, sparse stars.
- Lilac and green particles scatter around the cursor and settle back on their own.
- Hero text stays unchanged and easy to read.

## Non-goals

- Changing copy, buttons, the title animation or any other section.
- A pixel-identical copy of the reference.
- Orbit controls, or camera movement driven by the cursor.

## Failure conditions

- The title becomes hard to read.
- Scrolling stutters on a mid-range phone.
- The hero is blank while loading or when WebGL is unavailable.

## Approaches

1. **Procedural particle scene in WebGL (chosen).** Real depth, sharp at any size, can be reframed for mobile. Costs more work, and resembles the reference without being identical.
2. **Sample the reference image into particles.** Faster and more literal, but flat and limited by the 1316x740 source.

Remotion was ruled out because it renders video, which cannot react to the cursor.

## Design

### Scene

| Element | Behavior | Scatters |
|---|---|---|
| Dunes | Three layered lilac ridges, with a slow, slight undulation | Yes |
| Stream | Lilac particles flowing along a curve into the glow, turning white near it | Yes |
| Glow | Green particles around a soft white-green core, with a slow pulse | Particles yes, core no |
| Stars | Sparse, with a faint twinkle | No |
| Silhouettes | Two solid black figures with long shadows, always sharp | No |

Colors start from the site palette: `#B8A9D9`, `#7B6BB0`, `#B8E8AE`, `#6FCF5A`, on `#0A0A0A`.

### Scatter

- The cursor writes into a coarse grid of 2D offsets covering the hero. Each cell behaves as a damped spring, so it returns to rest without extra logic.
- The grid is uploaded as a small texture. Each particle reads its offset by screen position and multiplies it by its own random factor, so points scatter instead of sliding as a block.
- Push strength follows cursor speed, with a small minimum so slow movement still responds.
- Input is read from `#hero`, so the effect also works behind the text. The canvas has `pointer-events: none` and never blocks the buttons.
- On touch screens, taps and drags scatter particles without blocking scroll.

### Readability

A dark gradient sits between the canvas and the text, on the left on desktop and behind the text block on mobile.

### Mobile

At 768px and below, the scene is reframed with the glow and silhouettes centered low, and uses fewer particles.

### Performance

- WebGL2 with a small library (OGL), loaded only on the page that uses the hero.
- Starting budget: about 90k particles on desktop and 30k on mobile, tuned on real devices.
- Pixel ratio capped at 2 on desktop and 1.5 on mobile.
- Rendering pauses when the hero is off screen or the tab is hidden.
- At most 60 frames per second, 30 while nothing is interacting, and a cap on total pixels for large screens.
- On slow machines quality steps down automatically, ending in the still image. Visitors with data saving enabled get only the still.

### SEO

The text stays as server-rendered HTML and metadata does not change. The scene loads after the page has finished loading, and layers never shift the layout. Lighthouse results must not regress against `main`.

### Fallback

A still WebP exported from the finished scene, in desktop and mobile framings, is the initial background. The canvas fades in over it after its first frame. The still remains if WebGL2 is missing, the context is lost, or the visitor prefers reduced motion.

## Changes to existing code

- `src/components/Hero.astro`: replace the `hero3.webp` image, its zoom animation and the two blurred blobs with the canvas, still image and gradient. Remove the blob code from the entrance timeline and mouse handler.
- `src/layouts/Layout.astro`: remove the blob scroll parallax and the hero background mouse parallax. The latter would shift the canvas away from the real cursor position.
- New `src/scripts/hero-scene/`: particle layout, scatter grid, shaders and lifecycle in separate files.
- `public/hero3.webp` stays in the repository, unused.

## Verification

- Automated tests for the pure logic: particle layout stays in bounds, and the scatter grid responds, decays and returns to rest. The project has no test runner yet; the plan will add a minimal one.
- `astro build` passes.
- Browser check at desktop and mobile sizes: scatter, legibility, buttons, scroll, reduced motion and the WebGL fallback.

## Calls made by the builder

- Silhouettes are generic figures as in the reference, not likenesses.
- Library choice, particle counts, scatter radius and return speed are starting points, to be tuned live.
