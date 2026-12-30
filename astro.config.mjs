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
  adapter: vercel(),
  integrations: [react()],
});
