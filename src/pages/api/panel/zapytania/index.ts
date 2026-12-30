import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { MIGRATION_HINT, isMissingTable } from '../../../../lib/wspolne/db-ready';
import { parseInquiryQuery } from '../../../../lib/zapytania/model';
import { countInquiries, listInquiries } from '../../../../lib/zapytania/store';

// Lista zapytań z formularza (wszyscy zalogowani członkowie zespołu).
export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const query = parseInquiryQuery(ctx.url.searchParams);
  try {
    const [items, total] = await Promise.all([listInquiries(query), countInquiries(query)]);
    return json({ items, total, limit: query.limit, offset: query.offset });
  } catch (err) {
    if (isMissingTable(err)) return json({ error: MIGRATION_HINT }, 503);
    throw err;
  }
};
