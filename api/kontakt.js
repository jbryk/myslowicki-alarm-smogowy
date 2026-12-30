// Formularz kontaktowy: POST /api/kontakt -> e-mail przez Resend.
// Zmienne w Vercel: RESEND_API_KEY (wymagana), CONTACT_TO, CONTACT_FROM (opcjonalne).
const TO = process.env.CONTACT_TO || 'kontakt@myslowicki-alarm-smogowy.pl';
const FROM = process.env.CONTACT_FROM || 'Strona MAS <formularz@myslowicki-alarm-smogowy.pl>';
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]{2,}$/;
const tekst = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, blad: 'metoda' });
  }
  // Tylko z naszej strony
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  let originHost = '';
  try { originHost = new URL(req.headers.origin || '').host; } catch {}
  if (originHost !== host) return res.status(403).json({ ok: false, blad: 'pochodzenie' });

  let b;
  try { b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch { b = null; }
  if (!b || typeof b !== 'object') return res.status(400).json({ ok: false, blad: 'dane' });
  if (tekst(b.strona_www, 200)) return res.status(200).json({ ok: true }); // pułapka na boty

  const imie = tekst(b.imie, 100).replace(/[\r\n]+/g, ' ');
  const email = tekst(b.email, 200);
  const tresc = tekst(b.tresc, 5000);
  if (!imie || !tresc || !EMAIL.test(email)) return res.status(400).json({ ok: false, blad: 'dane' });

  const klucz = process.env.RESEND_API_KEY;
  if (!klucz) return res.status(503).json({ ok: false, blad: 'konfiguracja' });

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
      return res.status(502).json({ ok: false, blad: 'wysylka' });
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('Resend', e?.name);
    return res.status(502).json({ ok: false, blad: 'wysylka' });
  }
}
