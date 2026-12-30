import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { q } from '../../../../lib/panel/db';
import { isContactCategory } from '../../../../lib/kontakty/model';

// Zbiorcze ustawienie PROPOZYCJI kategorii (category_auto) – np. po przeliczeniu reguł.
// Nie zmienia kategorii ani weryfikacji: propozycję zatwierdza człowiek w /panel/kontakty/weryfikacja/.
// Tylko administrator. Body: { items: [{ id, category }] } (maks. 10 000).
export const prerender = false;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  if (auth.user.role !== 'admin') return json({ error: 'Tylko administrator.' }, 403);
  const p = await ctx.request.json().catch(() => null);
  const items = Array.isArray(p?.items) ? p.items : null;
  if (!items || items.length === 0 || items.length > 10000) return json({ error: 'Podaj od 1 do 10 000 pozycji.' }, 400);
  const ids: string[] = [];
  const cats: string[] = [];
  for (const it of items) {
    if (!it || typeof it.id !== 'string' || !UUID.test(it.id) || !isContactCategory(it.category)) {
      return json({ error: 'Nieprawidłowa pozycja.' }, 400);
    }
    ids.push(it.id);
    cats.push(it.category);
  }
  const rows = await q<{ n: number }>(
    `with v as (select unnest($1::uuid[]) as id, unnest($2::text[]) as cat),
          u as (update contacts c set category_auto = v.cat, updated_at = now()
                  from v where c.id = v.id and c.verified_at is null returning 1)
     select count(*)::int as n from u`,
    [ids, cats],
  );
  return json({ ok: true, changed: rows[0]?.n ?? 0 });
};
