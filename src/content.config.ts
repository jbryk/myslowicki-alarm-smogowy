import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

// Aktualności: plik src/content/aktualnosci/RRRR-MM-DD-tytul.md. Identyfikator (slug) to nazwa pliku bez .md,
// więc adresy /aktualnosci/<slug>/ są takie same jak przed migracją na Astro 7.
const aktualnosci = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/aktualnosci' }),
  schema: z.object({
    tytul: z.string(),
    data: z.coerce.date(),
    opis: z.string().optional(),
    obraz: z.string().optional(),
    autor: z.string().default('Mysłowicki Alarm Smogowy'),
  }),
});

export const collections = { aktualnosci };
