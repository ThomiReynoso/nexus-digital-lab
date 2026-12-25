// Development only. See index.html for how to run it.
import { fileURLToPath } from 'node:url';

export default {
  root: fileURLToPath(new URL('../..', import.meta.url)),
  // Kept apart from the cache of the Astro dev server, which may be running.
  cacheDir: 'node_modules/.vite-hero-stills',
  server: { port: 4330, open: '/tools/hero-stills/index.html' },
};
