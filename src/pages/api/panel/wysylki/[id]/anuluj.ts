import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/panel/auth';
import { cancelCampaign } from '../../../../../lib/wysylki/campaign';
import { adminApi, errorResponse, requireUuid } from '../../../../../lib/wysylki/guard';

// Anulowanie potwierdzonej albo wstrzymanej wysyłki. Tego nie da się cofnąć, można zrobić kopię.
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    await cancelCampaign(requireUuid(ctx.params.id));
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
};
