import type { APIRoute } from 'astro';
import { json } from '../../../../lib/panel/auth';
import { getCampaign, campaignStats, deleteCampaign, updateCampaign } from '../../../../lib/wysylki/campaign';
import { adminApi, errorResponse, readJson, requireUuid } from '../../../../lib/wysylki/guard';

// Odczyt wysyłki z licznikami, edycja (tylko w szkicu) i trwałe usunięcie (body: { nazwa }).
export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const campaign = await getCampaign(id);
    if (!campaign) return json({ error: 'Nie znaleziono wysyłki.' }, 404);
    return json({ campaign, stats: await campaignStats(id) });
  } catch (err) {
    return errorResponse(err);
  }
};

export const PATCH: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    await updateCampaign(id, await readJson(ctx.request));
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
};

export const DELETE: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const body = await readJson(ctx.request);
    await deleteCampaign(id, body.nazwa);
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
};
