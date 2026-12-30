import type { APIRoute } from 'astro';
import { createHash } from 'node:crypto';
import { json, panelApi } from '../../../../lib/panel/auth';
import { GitHubError, commit, readFile } from '../../../../lib/tresci/github';
import { OS_CZASU_PLIK, osCzasuNaPlik, walidujOsCzasu } from '../../../../lib/tresci/schema';

// Zapis osi czasu (src/data/timeline.json). Cała lista idzie jednym żądaniem i jednym commitem.
export const prerender = false;

const fail = (e: unknown) => {
  console.error('os-czasu', e);
  return e instanceof GitHubError ? json({ error: e.message }, e.status >= 500 ? 502 : e.status) : json({ error: 'Nie udało się zapisać osi czasu.' }, 500);
};

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);

  try {
    const { value, errors } = walidujOsCzasu(p.wydarzenia);
    if (!value) return json({ error: errors.join(' ') }, 400);

    const current = await readFile(OS_CZASU_PLIK);
    if (!current) return json({ error: 'Nie znaleziono pliku osi czasu w repozytorium.' }, 404);
    if (typeof p.sha !== 'string' || p.sha !== current.sha) {
      return json({ error: 'Oś czasu została zmieniona w międzyczasie. Odśwież stronę i powtórz zmiany.' }, 409);
    }

    const tresc = osCzasuNaPlik(value);
    if (tresc === current.text) return json({ ok: true, bezZmian: true, sha: current.sha });

    const { user } = auth;
    const liczba = value.length;
    await commit(`Panel: zmiana osi czasu (${liczba} wpisów) (zapisał: ${user.name || 'zespół'})`, [{ path: OS_CZASU_PLIK, content: tresc }]);
    // Nowy sha pliku (tak jak liczy go Git), żeby kolejny zapis z edytora nie dał konfliktu.
    const sha = createHash('sha1').update(`blob ${Buffer.byteLength(tresc)}\0${tresc}`).digest('hex');
    return json({ ok: true, sha, url: '/historia/' });
  } catch (e) {
    return fail(e);
  }
};
