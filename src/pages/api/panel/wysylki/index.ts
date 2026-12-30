import type { APIRoute } from 'astro';
import { json } from '../../../../lib/panel/auth';
import { adminApi, errorResponse, intParam, readJson, requireUuid, WysylkiError } from '../../../../lib/wysylki/guard';
import { createCampaign, deleteCampaign, listCampaigns, parseCampaignInput } from '../../../../lib/wysylki/campaign';
import { addInitialRecipients } from '../../../../lib/wysylki/selection';
import { isContactCategory, type ContactCategory } from '../../../../lib/kontakty/model';
import { resolveTargets } from '../../../../lib/kontakty/store';

// Lista i tworzenie wysyłek kampanii (tylko administrator).
// POST przyjmuje też odbiorców: { odbiorcy: { kategorie?: string[], listy?: string[], cel?: { ids } | { filter } } }.
export const prerender = false;

/** Sprawdza odbiorców przed utworzeniem szkicu, żeby błąd nie zostawił pustej wysyłki. */
async function parseRecipients(raw: unknown) {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const categories = Array.isArray(o.kategorie) ? o.kategorie : [];
  if (!categories.every(isContactCategory)) throw new WysylkiError('Nieznana kategoria odbiorców.', 400);
  const listIds = (Array.isArray(o.listy) ? o.listy : []).map((v) => requireUuid(v, 'identyfikator listy'));
  let ids: string[] = [];
  if (o.cel && typeof o.cel === 'object') {
    const target = await resolveTargets(o.cel);
    if ('error' in target) throw new WysylkiError(target.error, 400);
    ids = target.ids;
  }
  return { categories: categories as ContactCategory[], listIds, ids };
}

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
    const body = await readJson(ctx.request);
    const data = parseCampaignInput(body, false);
    const recipients = await parseRecipients(body.odbiorcy);
    const id = await createCampaign(data, auth.user.id);
    try {
      await addInitialRecipients(id, recipients);
    } catch (err) {
      // Bez tego ponowny zapis zostawiłby drugi, pusty szkic.
      await deleteCampaign(id, data.name).catch(() => undefined);
      throw err;
    }
    return json({ ok: true, id }, 201);
  } catch (err) {
    return errorResponse(err);
  }
};
