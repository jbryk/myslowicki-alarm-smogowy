import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/panel/auth';
import { pauseCampaign, resumeCampaign } from '../../../../../lib/wysylki/campaign';
import { adminApi, errorResponse, readJson, requireUuid, WysylkiError } from '../../../../../lib/wysylki/guard';

// Ręczna pauza i wznowienie wysyłki.
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const body = await readJson(ctx.request);
    if (body.akcja === 'pauza') {
      await pauseCampaign(id);
      return json({ ok: true, status: 'wstrzymana' });
    }
    if (body.akcja === 'wznow') {
      const status = await resumeCampaign(id);
      return json({ ok: true, status });
    }
    throw new WysylkiError('Nieznana akcja.', 400);
  } catch (err) {
    return errorResponse(err);
  }
};
