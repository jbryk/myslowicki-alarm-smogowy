// @ts-check
import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';
import react from '@astrojs/react';

// https://astro.build/config
// Strony publiczne są statyczne. Panel i endpointy /api/* mają `export const prerender = false`
// i działają jako funkcje Vercel (adapter).
export default defineConfig({
  site: 'https://myslowicki-alarm-smogowy.pl',
  output: 'static',
  build: { format: 'directory' },
  // Wbudowana ochrona Astro wyłączona: własną wersję (src/middleware.ts) wyjątki wypisu i webhooka.
  security: { checkOrigin: false },
  // Starsze przeglądarki (np. iOS 16) znają tylko (max-width), nie składnię (width<=860px). Stąd cssTarget bez minifikacji CSS.
  vite: { build: { cssMinify: false, cssTarget: ['chrome90', 'safari14', 'ios14', 'firefox88'] } },
  adapter: vercel(),
  integrations: [react()],
});
