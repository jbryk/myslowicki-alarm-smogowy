// Wysyłka e-maili systemowych panelu (logowanie, ustawianie hasła) przez Resend.
// Nadawca: kontakt@myslowicki-alarm-smogowy.pl (domena zweryfikowana w Resend). Bez zmiennych nadawcy.
// Bez RESEND_API_KEY funkcja zwraca false i nic nie wysyła (panel pokazuje wtedy komunikat).
import { env } from './db';

export const esc = (s: string) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const NADAWCA_ADRES = 'kontakt@myslowicki-alarm-smogowy.pl';
export const NADAWCA_NAZWA = 'Mysłowicki Alarm Smogowy';

interface Mail {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  fromName?: string;
  bcc?: string[];
}

export async function sendMail({ to, subject, html, text, replyTo, fromName, bcc }: Mail) {
  const apiKey = env('RESEND_API_KEY');
  if (!apiKey) {
    console.warn('Brak RESEND_API_KEY – e-mail nie został wysłany:', subject);
    return false;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: `${(fromName ?? NADAWCA_NAZWA).replace(/[<>"]/g, '')} <${NADAWCA_ADRES}>`,
      to: Array.isArray(to) ? to : [to],
      bcc,
      reply_to: replyTo,
      subject,
      html: wrap(html),
      text,
    }),
  });
  if (!res.ok) {
    console.error('Resend error', res.status, await res.text());
    return false;
  }
  return true;
}

function wrap(body: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#10314F;max-width:620px">
${body}
${FOOTER}
</div>`;
}

// Stopka maili systemowych: nazwa i adres nadawcy (bez danych firmowych).
const FOOTER = `<p style="margin-top:28px;border-top:1px solid #e2e8ee;padding-top:14px;font-size:12.5px;color:#5b6b78">
${esc(NADAWCA_NAZWA)} · <a href="https://myslowicki-alarm-smogowy.pl/" style="color:#0F75BC;text-decoration:none">myslowicki-alarm-smogowy.pl</a> · ${esc(NADAWCA_ADRES)}</p>`;

export const button = (href: string, label: string) =>
  `<p><a href="${esc(href)}" style="display:inline-block;background:#0F75BC;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:bold">${esc(label)}</a></p>`;
