import type { APIRoute } from 'astro';

// Formularz kontaktowy: POST /api/kontakt -> e-mail przez Resend.
// Zmienne w Vercel: RESEND_API_KEY (wymagana), CONTACT_TO, CONTACT_FROM (opcjonalne).
export const prerender = false;

const TO = process.env.CONTACT_TO || 'kontakt@myslowicki-alarm-smogowy.pl';
const FROM = process.env.CONTACT_FROM || 'Strona MAS <formularz@myslowicki-alarm-smogowy.pl>';
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]{2,}$/;
const tekst = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const json = (data: unknown, status: number) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export const POST: APIRoute = async ({ request }) => {
  // Tylko z naszej strony
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  let originHost = '';
  try { originHost = new URL(request.headers.get('origin') || '').host; } catch {}
  if (originHost !== host) return json({ ok: false, blad: 'pochodzenie' }, 403);

  let b: Record<string, unknown> | null;
  try { b = await request.json(); } catch { b = null; }
  if (!b || typeof b !== 'object') return json({ ok: false, blad: 'dane' }, 400);
  if (tekst(b.strona_www, 200)) return json({ ok: true }, 200); // pułapka na boty

  const imie = tekst(b.imie, 100).replace(/[\r\n]+/g, ' ');
  const email = tekst(b.email, 200);
  const tresc = tekst(b.tresc, 5000);
  if (!imie || !tresc || !EMAIL.test(email)) return json({ ok: false, blad: 'dane' }, 400);

  const klucz = process.env.RESEND_API_KEY;
  if (!klucz) return json({ ok: false, blad: 'konfiguracja' }, 503);

  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${klucz}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: FROM,
        to: [TO],
        reply_to: email,
        subject: `Wiadomość ze strony: ${imie}`,
        text: `${tresc}\n\n--\n${imie}\n${email}\nWysłano przez formularz na stronie. Odpowiedź trafi do nadawcy.`,
      }),
      signal: AbortSignal.timeout(9000),
    });
    if (!r.ok) {
      console.error('Resend', r.status);
      return json({ ok: false, blad: 'wysylka' }, 502);
    }
    return json({ ok: true }, 200);
  } catch (e) {
    console.error('Resend', (e as Error)?.name);
    return json({ ok: false, blad: 'wysylka' }, 502);
  }
};
