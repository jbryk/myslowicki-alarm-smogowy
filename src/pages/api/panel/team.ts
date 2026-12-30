import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../lib/panel/auth';
import { one, q, withTx } from '../../../lib/panel/db';
import { sendPasswordLink } from '../../../lib/panel/logowanie';

// Zespół: administrator dodaje, edytuje (także e-mail i rolę), wyłącza i usuwa osoby; każdy edytuje swój profil.
export const prerender = false;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Zmiany roli, wyłączenia i usunięcia administratora idą w transakcji z blokadą wierszy administratorów
// (for update). Dwie równoległe zmiany nie zdejmą obu administratorów naraz.
const zostajeInnyAdmin = async (tx: Parameters<Parameters<typeof withTx>[0]>[0], exceptId: string) => {
  await tx.query(`select id from users where role = 'admin' and active for update`);
  const r = await tx.query(`select count(*)::int as n from users where role = 'admin' and active and id <> $1`, [exceptId]);
  return Number(r.rows[0]?.n ?? 0) > 0;
};

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const { user } = auth;
  const p = await ctx.request.json().catch(() => ({}));
  const s = (k: string, max: number) => String(p[k] ?? '').trim().slice(0, max);
  const id = s('id', 36);
  // Akcje na istniejącej osobie wymagają poprawnego identyfikatora (bez tego zapytanie do bazy kończyłoby się błędem 500).
  if (id && !UUID.test(id)) return json({ error: 'Nieprawidłowy identyfikator osoby.' }, 400);
  if ((p.action === 'reset' || p.action === 'delete' || p.action === 'wyloguj') && !UUID.test(id)) return json({ error: 'Nieprawidłowy identyfikator osoby.' }, 400);
  const isSelf = id === user.id;
  const isAdmin = user.role === 'admin';
  if (!isSelf && !isAdmin) return json({ error: 'Tylko administrator może zmieniać dane innych osób.' }, 403);

  // Link do ustawienia hasła (administrator) – ten sam mail co reset z /admin/haslo/.
  if (p.action === 'reset') {
    if (!isAdmin) return json({ error: 'Tylko administrator może wysyłać linki do hasła.' }, 403);
    const target = await one<{ email: string; active: boolean }>(`select email, active from users where id = $1`, [id]);
    if (!target) return json({ error: 'Nie znaleziono osoby.' }, 404);
    if (!target.active) return json({ error: 'Osoba jest wyłączona – najpierw ją włącz.' }, 400);
    const sent = await sendPasswordLink(target.email);
    return json({ ok: true, sent });
  }

  // Zakończenie wszystkich sesji osoby (zgubiony telefon, cudzy komputer).
  if (p.action === 'wyloguj') {
    if (!isAdmin) return json({ error: 'Tylko administrator może wylogować inną osobę.' }, 403);
    await q(`delete from sessions where user_id = $1`, [id]);
    return json({ ok: true });
  }

  // Usunięcie osoby z panelu (jej wpisy w zapytaniach i wysyłkach zostają).
  if (p.action === 'delete') {
    if (!isAdmin) return json({ error: 'Tylko administrator może usuwać osoby.' }, 403);
    if (isSelf) return json({ error: 'Nie możesz usunąć własnego konta.' }, 400);
    const target = await one<{ role: string; active: boolean }>(`select role, active from users where id = $1`, [id]);
    if (!target) return json({ error: 'Nie znaleziono osoby.' }, 404);
    const ok = await withTx(async (tx) => {
      if (target.role === 'admin' && target.active && !(await zostajeInnyAdmin(tx, id))) return false;
      await tx.query(`delete from users where id = $1`, [id]);
      return true;
    });
    if (!ok) return json({ error: 'W zespole musi zostać co najmniej jeden aktywny administrator.' }, 400);
    return json({ ok: true });
  }

  const email = s('email', 160).toLowerCase();
  if (email && !EMAIL.test(email)) return json({ error: 'Podaj poprawny e-mail.' }, 400);

  // Nowa osoba
  if (!id) {
    if (!email) return json({ error: 'Podaj e-mail.' }, 400);
    const jest = await one<{ active: boolean }>(`select active from users where lower(email) = $1`, [email]);
    if (jest) {
      return json({ error: jest.active ? 'Ta osoba jest już w zespole.' : 'Ta osoba jest w zespole, ale wyłączona. Zaznacz przy niej „aktywny”.' }, 409);
    }
    const row = await one(
      `insert into users (email, name, title, phone, role) values ($1,$2,$3,$4,$5)
       on conflict (email) do update set active = true returning id`,
      [email, s('name', 120), s('title', 120), s('phone', 40), p.role === 'admin' ? 'admin' : 'member'],
    );
    let linkSent: boolean | null = null;
    if (p.sendPasswordLink && row?.id) linkSent = await sendPasswordLink(email);
    return json({ ok: true, id: row?.id, linkSent });
  }

  // Edycja
  if (email && isAdmin) {
    const taken = await one(`select 1 from users where lower(email) = $1 and id <> $2`, [email, id]);
    if (taken) return json({ error: 'Ten e-mail ma już inna osoba w zespole.' }, 409);
    await q(`update users set email = $2 where id = $1`, [id, email]);
  }
  await q(`update users set name = $2, title = $3, phone = $4 where id = $1`, [id, s('name', 120), s('title', 120), s('phone', 40)]);
  if (isAdmin && ('role' in p || 'active' in p)) {
    const role = p.role === 'admin' ? 'admin' : 'member';
    const active = isSelf ? true : p.active !== false;
    const ok = await withTx(async (tx) => {
      if ((role !== 'admin' || !active) && !(await zostajeInnyAdmin(tx, id))) return false;
      await tx.query(`update users set role = $2, active = $3 where id = $1`, [id, role, active]);
      if (!active) await tx.query(`delete from sessions where user_id = $1`, [id]);
      return true;
    });
    if (!ok) return json({ error: 'W zespole musi zostać co najmniej jeden aktywny administrator.' }, 400);
  }
  return json({ ok: true });
};
