import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { ContactEditError, createKontakt, filterFromSearchParams, listKontakty } from '../../../../lib/kontakty/store';

// Lista kontaktów z filtrami (GET, filtry w parametrach adresu, patrz filterFromSearchParams) i ręczne dodanie jednego kontaktu (POST).
export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const sp = new URL(ctx.request.url).searchParams;
  const filter = filterFromSearchParams(sp);
  const limit = Number(sp.get('limit')) || 50;
  const offset = Number(sp.get('offset')) || 0;
  const { rows, total } = await listKontakty(filter, { limit, offset });
  return json({ rows, total });
};

// Dodaje członek zespołu. Zgodę na wiadomości może wpisać tylko administrator (tak jak przy imporcie).
export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const body = await ctx.request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);
  if (body.consentSource && auth.user.role !== 'admin') return json({ error: 'Zgodę może wpisać tylko administrator.' }, 403);
  try {
    const res = await createKontakt(body, auth.user.id);
    if ('existingId' in res) return json({ error: 'Ten adres jest już w bazie.', id: res.existingId }, 409);
    return json({ ok: true, contact: res.contact }, 201);
  } catch (err) {
    if (err instanceof ContactEditError) return json({ error: err.message }, err.status);
    throw err;
  }
};
