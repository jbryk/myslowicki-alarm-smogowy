import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../../lib/panel/auth';
import { GitHubError, commit, readFile, type Change } from '../../../../../lib/tresci/github';
import { AKTUALNOSCI_DIR, aktualnoscNaPlik, slugify, walidujAktualnosc } from '../../../../../lib/tresci/schema';
import { przygotujZdjecie } from '../../../../../lib/tresci/zdjecia';

// Nowa aktualność: plik src/content/aktualnosci/RRRR-MM-DD-slug.md, commit na main (Vercel publikuje stronę).
export const prerender = false;

const fail = (e: unknown) => {
  console.error('aktualnosci', e);
  return e instanceof GitHubError ? json({ error: e.message }, e.status >= 500 ? 502 : e.status) : json({ error: 'Nie udało się zapisać aktualności.' }, 500);
};

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);

  try {
    const { value, errors } = walidujAktualnosc(p.dane ?? {});
    if (!value) return json({ error: errors.join(' ') }, 400);
    const slug = `${value.data}-${slugify(value.tytul)}`;
    if (slugify(value.tytul).length < 3) return json({ error: 'Tytuł jest za krótki, żeby utworzyć z niego adres strony.' }, 400);

    const path = `${AKTUALNOSCI_DIR}/${slug}.md`;
    if (await readFile(path)) return json({ error: 'Aktualność o takim tytule i dacie już istnieje. Zmień tytuł albo datę.' }, 409);

    const changes: Change[] = [];
    if (p.zdjecie) {
      const z = await przygotujZdjecie(p.zdjecie);
      if ('error' in z) return json({ error: z.error }, 400);
      changes.push(z.change);
      value.obraz = z.publicPath;
    }
    changes.unshift({ path, content: aktualnoscNaPlik(value) });

    const { user } = auth;
    await commit(`Panel: nowa aktualność: ${value.tytul.slice(0, 80)} (zapisał: ${user.name || "zespół"})`, changes);
    return json({ ok: true, slug, url: `/aktualnosci/${slug}/` });
  } catch (e) {
    return fail(e);
  }
};
