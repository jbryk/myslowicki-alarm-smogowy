import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import {
  addToList,
  createList,
  deleteList,
  listLists,
  removeFromList,
  renameList,
  resolveTargets,
} from '../../../../lib/kontakty/store';
import { clampText } from '../../../../lib/wspolne/normalize';

// Listy zapisane kontaktów. GET: lista z liczbą członków.
// POST action: utworz | dodaj | usun_z (członek zespołu) oraz zmien_nazwe | usun (administrator).
export const prerender = false;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  return json({ lists: await listLists() });
};

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const { user } = auth;
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);
  const listId = typeof p.listId === 'string' && UUID_RE.test(p.listId) ? p.listId : null;
  const name = clampText(p.name, 120);

  if (p.action === 'utworz') {
    if (!name) return json({ error: 'Podaj nazwę listy.' }, 400);
    const id = await createList(name, user.id);
    return json({ ok: true, id });
  }
  if (!listId) return json({ error: 'Nie wybrano listy.' }, 400);

  if (p.action === 'dodaj' || p.action === 'usun_z') {
    const target = await resolveTargets(p);
    if ('error' in target) return json({ error: target.error }, 400);
    const changed =
      p.action === 'dodaj' ? await addToList(listId, target.ids) : await removeFromList(listId, target.ids);
    return json({ ok: true, changed });
  }
  if (user.role !== 'admin') return json({ error: 'Tę operację wykonuje administrator.' }, 403);
  if (p.action === 'zmien_nazwe') {
    if (!name) return json({ error: 'Podaj nazwę listy.' }, 400);
    await renameList(listId, name);
    return json({ ok: true });
  }
  if (p.action === 'usun') {
    await deleteList(listId);
    return json({ ok: true });
  }
  return json({ error: 'Nieznana operacja.' }, 400);
};
