import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/panel/auth';
import { changeSelection, loadSelectionView, normalizeFilter, filterFromSearch } from '../../../../../lib/wysylki/selection';
import { adminApi, errorResponse, intParam, readJson, requireUuid } from '../../../../../lib/wysylki/guard';

// Odbiorcy kampanii: GET widok z filtrem, POST zmiana zaznaczenia (add, remove, zapisz_liste, dodaj_liste).
export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const sp = ctx.url.searchParams;
    const view = await loadSelectionView(
      id,
      filterFromSearch(sp),
      intParam(sp.get('limit'), 100, 1, 200),
      intParam(sp.get('offset'), 0, 0, 1_000_000),
    );
    return json(view);
  } catch (err) {
    return errorResponse(err);
  }
};

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    const body = await readJson(ctx.request);
    const result = await changeSelection(id, {
      op: body.op,
      filter: normalizeFilter(body.filter),
      ids: body.ids,
      name: body.name,
      listId: body.listId,
    });
    return json({ ok: true, ...result });
  } catch (err) {
    return errorResponse(err);
  }
};
