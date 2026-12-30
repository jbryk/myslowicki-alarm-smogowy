import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { filterFromSearchParams, listKontakty } from '../../../../lib/kontakty/store';

// Lista kontaktów z filtrami (GET). Filtry w parametrach adresu, patrz filterFromSearchParams.
export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const sp = new URL(ctx.request.url).searchParams;
  const filter = filterFromSearchParams(sp);
  const limit = Number(sp.get('limit')) || 50;
  const offset = Number(sp.get('offset')) || 0;
  const { rows, total } = await listKontakty(filter, { limit, offset });
  return json({ rows, total });
};
