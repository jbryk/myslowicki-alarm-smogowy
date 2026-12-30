import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/panel/auth';
import { duplicateCampaign } from '../../../../../lib/wysylki/campaign';
import { adminApi, errorResponse, readJson, requireUuid } from '../../../../../lib/wysylki/guard';

// Kopia wysyłki jako nowy szkic. Body: { odbiorcy?: boolean } (true = z tymi samymi zaznaczonymi kontaktami).
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const body = await readJson(ctx.request);
    return json({ ok: true, id: await duplicateCampaign(id, body.odbiorcy === true, auth.user.id) }, 201);
  } catch (err) {
    return errorResponse(err);
  }
};
