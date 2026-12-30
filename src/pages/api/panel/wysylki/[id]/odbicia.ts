import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/panel/auth';
import { recordBounces } from '../../../../../lib/wysylki/campaign';
import { adminApi, errorResponse, readJson, requireUuid, WysylkiError } from '../../../../../lib/wysylki/guard';
import { normalizeEmail } from '../../../../../lib/wspolne/normalize';

// Ręczne wpisanie odbić z panelu Resend (gdy webhook nie działa) albo adresów z domen bez poczty.
// Body: { emails: string[], powod: 'odbicie' | 'domena' }. Blokuje kontakty na przyszłość, niczego nie wysyła.
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const body = await readJson(ctx.request);
    if (body.powod !== 'odbicie' && body.powod !== 'domena') throw new WysylkiError('Nieznany powód.', 400);
    if (!Array.isArray(body.emails) || body.emails.length > 2000) throw new WysylkiError('Nieprawidłowa lista adresów.', 400);
    const emails = [...new Set(body.emails.map((e) => normalizeEmail(e)).filter((e): e is string => !!e))];
    if (!emails.length) throw new WysylkiError('Brak poprawnych adresów.', 400);
    return json({ ok: true, ...(await recordBounces(id, emails, body.powod, auth.user.id)) });
  } catch (err) {
    return errorResponse(err);
  }
};
