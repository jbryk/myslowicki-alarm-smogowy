import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { deleteContactsPermanently, resolveTargets } from '../../../../lib/kontakty/store';

// Trwałe usunięcie kontaktów w kategorii „do_usuniecia” (tylko administrator, po potwierdzeniu w UI).
// Body: { ids?: string[], filter?: ContactFilter, potwierdzenie: true }
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  if (auth.user.role !== 'admin') return json({ error: 'Usuwa tylko administrator.' }, 403);
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);
  if (p.potwierdzenie !== true) return json({ error: 'Brak potwierdzenia usunięcia.' }, 400);

  const target = await resolveTargets(p);
  if ('error' in target) return json({ error: target.error }, 400);
  const deleted = await deleteContactsPermanently(target.ids);
  return json({ ok: true, deleted, pominiete: target.ids.length - deleted });
};
