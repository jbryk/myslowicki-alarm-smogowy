import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { changeConsent, ContactEditError, type ConsentAction } from '../../../../lib/kontakty/store';
import { clampText } from '../../../../lib/wspolne/normalize';

// Zgoda i blokada jednego kontaktu. Body: { id, akcja: 'zgoda'|'cofnij_zgode'|'wypisz'|'odblokuj', zrodlo? }
// Wypisać i cofnąć zgodę może każdy w zespole, włączyć zgodę i odblokować tylko administrator.
export const prerender = false;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS: readonly ConsentAction[] = ['zgoda', 'cofnij_zgode', 'wypisz', 'odblokuj'];

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p.id !== 'string' || !UUID_RE.test(p.id)) return json({ error: 'Nieprawidłowe dane.' }, 400);
  const action = ACTIONS.find((a) => a === p.akcja);
  if (!action) return json({ error: 'Nieznana operacja.' }, 400);
  if ((action === 'zgoda' || action === 'odblokuj') && auth.user.role !== 'admin') {
    return json({ error: 'Tę operację wykonuje administrator.' }, 403);
  }
  try {
    await changeConsent(p.id, action, clampText(p.zrodlo, 200), auth.user.id);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof ContactEditError) return json({ error: err.message }, err.status);
    throw err;
  }
};
