import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/panel/auth';
import { confirmCampaign, unconfirmCampaign } from '../../../../../lib/wysylki/campaign';
import { adminApi, errorResponse, readJson, requireUuid, WysylkiError } from '../../../../../lib/wysylki/guard';

// Potwierdzenie wysyłki (zamraża treść i odbiorców) albo cofnięcie potwierdzenia (tylko przed startem).
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const body = await readJson(ctx.request);
    if (body.cofnij === true) {
      await unconfirmCampaign(id);
      return json({ ok: true });
    }
    if (typeof body.expectedHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.expectedHash)) {
      throw new WysylkiError('Brak skrótu treści. Odśwież stronę.', 400);
    }
    const { total } = await confirmCampaign(id, body.expectedHash, auth.user.id);
    return json({ ok: true, total });
  } catch (err) {
    return errorResponse(err);
  }
};
