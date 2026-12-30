import type { APIRoute } from 'astro';
import { clientIp } from '../../lib/panel/logowanie';
import { przyjmijZgloszenie } from '../../lib/zapytania/zgloszenie';

// Formularz kontaktowy: POST /api/kontakt. Zgłoszenie idzie do bazy (gdy jest DATABASE_URL)
// i na e-mail do biura przez Resend (gdy jest RESEND_API_KEY). Zmienne w Vercel: patrz README.
export const prerender = false;

const json = (data: unknown, status: number) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

// Inne metody niż POST: 405 z informacją o dozwolonej metodzie (jak wcześniej w programie pocztowym).
const nieDozwolone = () =>
  new Response(JSON.stringify({ ok: false, blad: 'metoda' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json; charset=utf-8', Allow: 'POST' },
  });
export const GET: APIRoute = nieDozwolone;

export const POST: APIRoute = async ({ request }) => {
  // Tylko z naszej strony
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  let originHost = '';
  try { originHost = new URL(request.headers.get('origin') || '').host; } catch {}
  if (originHost !== host) return json({ ok: false, blad: 'pochodzenie' }, 403);

  let b: Record<string, unknown> | null;
  try { b = await request.json(); } catch { b = null; }
  if (!b || typeof b !== 'object') return json({ ok: false, blad: 'dane' }, 400);
  if (typeof b.strona_www === 'string' && b.strona_www.trim()) return json({ ok: true }, 200); // pułapka na boty

  const wynik = await przyjmijZgloszenie(b, clientIp(request), '/kontakt/');
  if (wynik.ok) return json({ ok: true }, 200);
  switch (wynik.blad) {
    case 'dane':
      return json({ ok: false, blad: 'dane' }, 400);
    case 'limit':
      return json({ ok: false, blad: 'limit' }, 429);
    case 'konfiguracja':
      return json({ ok: false, blad: 'konfiguracja' }, 503);
    default:
      return json({ ok: false, blad: 'wysylka' }, 502);
  }
};
