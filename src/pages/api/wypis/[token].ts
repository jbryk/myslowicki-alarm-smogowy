import type { APIRoute } from 'astro';
import { q, one } from '../../../lib/panel/db';
import { verifyUnsubToken } from '../../../lib/wspolne/unsub-token';

// Wypis z wiadomości handlowych.
// GET  – tylko przekierowanie na stronę potwierdzenia, bez zmiany stanu (filtry poczty klikają GET).
// POST – zmiana stanu. One-Click (List-Unsubscribe-Post) dostaje 200, formularz na stronie dostaje 303.
// Brak sprawdzenia sameOrigin: klienty poczty wysyłają POST z zewnątrz.
export const prerender = false;

const TEXT = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };

function checkToken(token: string | undefined): string | null {
  try {
    return verifyUnsubToken(token ?? '');
  } catch {
    // Brak UNSUB_SECRET: nie przetwarzamy niczego.
    console.error('wypis: brak lub zbyt krótki UNSUB_SECRET');
    return null;
  }
}

export const GET: APIRoute = async ({ params, redirect }) => {
  const token = params.token ?? '';
  return redirect(`/wypis/${encodeURIComponent(token)}/`, 302);
};

export const POST: APIRoute = async ({ params, request, redirect }) => {
  const token = params.token ?? '';
  const contactId = checkToken(token);
  const body = await request.text().catch(() => '');
  const oneClick = new URLSearchParams(body).get('List-Unsubscribe') === 'One-Click';

  if (!contactId) {
    if (oneClick) return new Response('Link jest nieprawidłowy.', { status: 400, headers: TEXT });
    return redirect(`/wypis/${encodeURIComponent(token)}/?blad=1`, 303);
  }

  try {
    // Kontakt mógł zostać usunięty: wtedy odpowiadamy tak samo, bez zdradzania, czy adres istnieje.
    const exists = await one<{ id: string }>(`select id from contacts where id = $1`, [contactId]);
    if (exists) {
      // Zmiana tylko, gdy coś jeszcze jest do zmiany, więc powtórne kliknięcie nie dubluje wpisu w logu.
      const changed = await one<{ email: string }>(
        `update contacts
         set consent_marketing = false,
             unsubscribed_at = coalesce(unsubscribed_at, now()),
             updated_at = now()
         where id = $1 and (unsubscribed_at is null or consent_marketing)
         returning email`,
        [contactId],
      );
      if (changed) {
        await q(
          `insert into consent_log (email, contact_id, event, source, detail)
           values ($1, $2, 'wypis', 'link wypisu', 'wypis z wiadomości')`,
          [changed.email, contactId],
        );
      }
    }
  } catch (err) {
    console.error('wypis: błąd zapisu', (err as { code?: string })?.code ?? 'nieznany');
    if (oneClick) return new Response('Błąd serwera.', { status: 500, headers: TEXT });
    return redirect(`/wypis/${encodeURIComponent(token)}/?blad=1`, 303);
  }

  if (oneClick) return new Response('Wypisano.', { status: 200, headers: TEXT });
  return redirect(`/wypis/${encodeURIComponent(token)}/?wypisano=1`, 303);
};
