import type { APIRoute } from 'astro';
import { json } from '../../../../lib/panel/auth';
import { adminApi, errorResponse, intParam, readJson } from '../../../../lib/wysylki/guard';
import { createCampaign, listCampaigns, parseCampaignInput } from '../../../../lib/wysylki/campaign';

// Lista i tworzenie wysyłek kampanii (tylko administrator).
export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const sp = ctx.url.searchParams;
    const campaigns = await listCampaigns(intParam(sp.get('limit'), 50, 1, 200), intParam(sp.get('offset'), 0, 0, 1_000_000));
    return json({ campaigns });
  } catch (err) {
    return errorResponse(err);
  }
};

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const data = parseCampaignInput(await readJson(ctx.request), false);
    const id = await createCampaign(data, auth.user.id);
    return json({ ok: true, id }, 201);
  } catch (err) {
    return errorResponse(err);
  }
};
