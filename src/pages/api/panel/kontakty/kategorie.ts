import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { resolveTargets, setCategory } from '../../../../lib/kontakty/store';
import { isContactCategory } from '../../../../lib/kontakty/model';

// Kategoria kontaktów (zatwierdzenie przez człowieka). Dostępne dla wszystkich członków zespołu.
// Body: { ids?: string[], filter?: ContactFilter, category?: string } albo { ids|filter, accept: true }.
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);

  const target = await resolveTargets(p);
  if ('error' in target) return json({ error: target.error }, 400);

  let changed: number;
  if (p.accept === true) {
    changed = await setCategory(target.ids, { accept: true }, auth.user.id);
  } else if (isContactCategory(p.category)) {
    changed = await setCategory(target.ids, { category: p.category }, auth.user.id);
  } else {
    return json({ error: 'Wybierz kategorię albo zatwierdź propozycję.' }, 400);
  }
  return json({ ok: true, changed });
};
