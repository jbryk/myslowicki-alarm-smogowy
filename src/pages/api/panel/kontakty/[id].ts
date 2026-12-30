import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { ContactEditError, deleteContact, getKontakt, updateKontakt } from '../../../../lib/kontakty/store';

// Odczyt, edycja (także adresu e-mail) i usunięcie kontaktu. Kategorie mają osobny endpoint (kategorie.ts).
export const prerender = false;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = ['email', 'name', 'company', 'phone', 'position', 'city', 'notes', 'tags'] as const;

export const GET: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const id = ctx.params.id ?? '';
  if (!UUID_RE.test(id)) return json({ error: 'Nieprawidłowy identyfikator.' }, 400);
  const contact = await getKontakt(id);
  if (!contact) return json({ error: 'Nie znaleziono kontaktu.' }, 404);
  return json({ contact });
};

export const PATCH: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const id = ctx.params.id ?? '';
  if (!UUID_RE.test(id)) return json({ error: 'Nieprawidłowy identyfikator.' }, 400);
  const body = await ctx.request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);
  const patch: Record<string, unknown> = {};
  for (const key of FIELDS) if (key in body) patch[key] = body[key];
  try {
    const contact = await updateKontakt(id, patch as Parameters<typeof updateKontakt>[1]);
    if (!contact) return json({ error: 'Nie znaleziono kontaktu.' }, 404);
    return json({ ok: true, contact });
  } catch (err) {
    if (err instanceof ContactEditError) return json({ error: err.message }, err.status);
    throw err;
  }
};

// Trwałe usunięcie jednego kontaktu (tylko administrator, po potwierdzeniu w UI).
export const DELETE: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  if (auth.user.role !== 'admin') return json({ error: 'Usuwa tylko administrator.' }, 403);
  const id = ctx.params.id ?? '';
  if (!UUID_RE.test(id)) return json({ error: 'Nieprawidłowy identyfikator.' }, 400);
  const res = await deleteContact(id);
  if (res === 'brak') return json({ error: 'Nie znaleziono kontaktu.' }, 404);
  if (res === 'zablokowany') return json({ error: 'Adres jest wypisany albo zablokowany. Zostaje w bazie, żeby nie dostał więcej wiadomości.' }, 409);
  return json({ ok: true });
};
