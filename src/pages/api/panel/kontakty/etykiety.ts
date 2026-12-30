import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { changeTags, resolveTargets } from '../../../../lib/kontakty/store';
import { normalizeTags } from '../../../../lib/kontakty/parse';

// Etykiety w wielu kontaktach naraz. Body: { ids | filter, dodaj?: string, usun?: string } (kilka etykiet po „;”).
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);
  const add = normalizeTags(p.dodaj);
  const remove = normalizeTags(p.usun);
  if (!add.length && !remove.length) return json({ error: 'Podaj etykietę.' }, 400);
  const target = await resolveTargets(p);
  if ('error' in target) return json({ error: target.error }, 400);
  return json({ ok: true, changed: await changeTags(target.ids, add, remove) });
};
