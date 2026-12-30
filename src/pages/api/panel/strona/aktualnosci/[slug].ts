import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../../lib/panel/auth';
import { GitHubError, commit, readFile, type Change } from '../../../../../lib/tresci/github';
import { AKTUALNOSCI_DIR, SLUG_RE, aktualnoscNaPlik, walidujAktualnosc, aktualnoscZPliku } from '../../../../../lib/tresci/schema';
import { przygotujZdjecie } from '../../../../../lib/tresci/zdjecia';

// Edycja i usunięcie aktualności. Adres (nazwa pliku) się nie zmienia, żeby nie psuć starych linków.
export const prerender = false;

const fail = (e: unknown) => {
  console.error('aktualnosci', e);
  return e instanceof GitHubError ? json({ error: e.message }, e.status >= 500 ? 502 : e.status) : json({ error: 'Nie udało się zapisać zmian.' }, 500);
};

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const slug = ctx.params.slug ?? '';
  if (!SLUG_RE.test(slug)) return json({ error: 'Nieprawidłowy adres aktualności.' }, 400);
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);

  try {
    const path = `${AKTUALNOSCI_DIR}/${slug}.md`;
    const current = await readFile(path);
    if (!current) return json({ error: 'Ta aktualność nie istnieje (mogła zostać usunięta).' }, 404);
    // Ochrona przed nadpisaniem cudzej zmiany: edytor wysyła sha wersji, którą otworzył.
    if (typeof p.sha !== 'string' || p.sha !== current.sha) {
      return json({ error: 'Aktualność została zmieniona w międzyczasie. Odśwież stronę i powtórz zmiany.' }, 409);
    }

    const { value, errors } = walidujAktualnosc(p.dane ?? {});
    if (!value) return json({ error: errors.join(' ') }, 400);

    const changes: Change[] = [];
    if (p.zdjecie) {
      const z = await przygotujZdjecie(p.zdjecie);
      if ('error' in z) return json({ error: z.error }, 400);
      changes.push(z.change);
      value.obraz = z.publicPath;
    }
    const nowaTresc = aktualnoscNaPlik(value);
    if (nowaTresc === current.text && changes.length === 0) return json({ ok: true, bezZmian: true, url: `/aktualnosci/${slug}/` });
    changes.unshift({ path, content: nowaTresc });

    const { user } = auth;
    await commit(`Panel: zmiana aktualności: ${value.tytul.slice(0, 80)} (zapisał: ${user.name || 'zespół'})`, changes);
    return json({ ok: true, url: `/aktualnosci/${slug}/`, dane: aktualnoscZPliku(nowaTresc) });
  } catch (e) {
    return fail(e);
  }
};

export const DELETE: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const slug = ctx.params.slug ?? '';
  if (!SLUG_RE.test(slug)) return json({ error: 'Nieprawidłowy adres aktualności.' }, 400);
  try {
    const path = `${AKTUALNOSCI_DIR}/${slug}.md`;
    const current = await readFile(path);
    if (!current) return json({ error: 'Ta aktualność już nie istnieje.' }, 404);
    // Zdjęcie zostaje w public/okladki (może być użyte gdzie indziej); usuwamy tylko wpis.
    const { user } = auth;
    const tytul = aktualnoscZPliku(current.text).tytul.slice(0, 80);
    await commit(`Panel: usunięto aktualność: ${tytul} (zapisał: ${user.name || 'zespół'})`, [{ path, delete: true }]);
    return json({ ok: true });
  } catch (e) {
    return fail(e);
  }
};
