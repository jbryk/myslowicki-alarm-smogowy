import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/panel/auth';
import { runPorcja } from '../../../../../lib/wysylki/campaign';
import { adminApi, errorResponse, intParam, requireUuid, WysylkiError } from '../../../../../lib/wysylki/guard';
import { isContactCategory } from '../../../../../lib/kontakty/model';

// Jedna porcja wysyłki (max 200 adresów). Front wywołuje ją w pętli „Wyślij dalej”.
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const body = ((await ctx.request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    // Opcjonalnie tylko jedna kategoria (np. próbna paczka). Nieznana wartość = błąd, a nie wysyłka do wszystkich.
    if (body.kategoria !== undefined && !isContactCategory(body.kategoria)) throw new WysylkiError('Nieznana kategoria.', 400);
    const category = isContactCategory(body.kategoria) ? body.kategoria : undefined;
    const result = await runPorcja(id, { maxRecipients: intParam(body.maxRecipients, 200, 1, 200), category });
    // 409: porcja trwa w innej karcie albo wysyłka nie może ruszyć (status, zmieniona treść).
    const conflict = result.powod === 'trwa' || result.powod === 'zablokowana';
    return json({ ...result, ok: !conflict }, conflict ? 409 : 200);
  } catch (err) {
    return errorResponse(err);
  }
};
