import { createHash } from 'node:crypto';
import { env } from '../panel/db';
import { escapeHtml } from '../wspolne/normalize';
import { unsubToken } from '../wspolne/unsub-token';
import { htmlToText, sanitizeHtml } from './sanitize';
import { NADAWCA_EMAIL, NADAWCA_NAZWA, SITE, nadawcaAdres } from './nadawca';

// Składanie wiadomości kampanii: zmienne, stopka z danymi nadawcy, link wypisu, nagłówki List-Unsubscribe.

/** Wersja stopki wchodzi do skrótu treści: zmiana stopki wymaga ponownego potwierdzenia. */
export const FOOTER_VERSION = 'stopka-1';
/** Token używany w podglądzie i w linkach testowych, gdy adresata nie ma w bazie. */
export const PREVIEW_TOKEN = 'PODGLAD';

export interface CampaignContent {
  subject: string;
  body_html: string;
  reply_to: string | null;
}

export interface RecipientData {
  /** id kontaktu; null = podgląd (link wypisu prowadzi do strony podglądu). */
  id: string | null;
  name: string | null;
  company: string | null;
  email: string;
}

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

/** Nadawca wysyłek (env MARKETING_FROM, domyślnie Mysłowicki Alarm Smogowy <kontakt@…>). */
export function marketingFrom(): string {
  return env('MARKETING_FROM') || `${NADAWCA_NAZWA} <${NADAWCA_EMAIL}>`;
}

/** Adres odpowiedzi, gdy kampania nie ma własnego. */
export function defaultReplyTo(): string {
  return env('MARKETING_REPLY_TO') || NADAWCA_EMAIL;
}

/** Wiersz z danymi nadawcy do stopki (HTML i tekst): nazwa, adres pocztowy (jeśli podany) i e-mail. */
function nadawcaLinia(): string {
  const adres = nadawcaAdres();
  return [NADAWCA_NAZWA, adres, NADAWCA_EMAIL].filter(Boolean).join(', ');
}

/** Skrót treści i wersji stopki. Potwierdzenie wysyłki sprawdza ten skrót. */
export function hashCampaignContent(c: CampaignContent): string {
  return createHash('sha256')
    .update(JSON.stringify([c.subject, c.body_html, c.reply_to ?? '', FOOTER_VERSION]))
    .digest('hex');
}

function linksFor(id: string | null): { page: string; api: string } {
  const token = id ? unsubToken(id) : PREVIEW_TOKEN;
  return { page: `${SITE}/wypis/${token}/`, api: `${SITE}/api/wypis/${token}/` };
}

const VAR_RE = /\{\{\s*(imie|firma)\s*(?:\|([^}]*))?\}\}/g;

/** Podstawia {{imie}} i {{firma}}; po „|” można podać zapasowy tekst, np. {{imie|Szanowni Państwo}}. */
function applyVars(text: string, vars: Record<'imie' | 'firma', string>, html: boolean): string {
  return text.replace(VAR_RE, (_m, key: 'imie' | 'firma', fallback?: string) => {
    const value = (vars[key] || fallback || '').trim();
    return html ? escapeHtml(value) : value.replace(/[\r\n]+/g, ' ');
  });
}

function firstName(name: string | null): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return first.length > 40 ? '' : first;
}

function footerHtml(id: string | null): string {
  const links = linksFor(id);
  return `<hr style="border:0;border-top:1px solid #e2e8ee;margin:28px 0 12px">
<p style="font-size:12px;line-height:1.5;color:#5b6b78">${escapeHtml(nadawcaLinia())}<br>
Nie chcesz otrzymywać takich wiadomości? <a href="${links.page}" style="color:#0F75BC">Wypisz się jednym kliknięciem</a>.</p>`;
}

/** Gotowa wiadomość dla jednego adresata (temat, HTML, tekst i nagłówki wypisu). */
export function renderCampaign(c: CampaignContent, r: RecipientData): RenderedMail {
  const vars = { imie: firstName(r.name), firma: (r.company ?? '').trim() };
  const subject = applyVars(c.subject, vars, false).slice(0, 300);
  const body = applyVars(sanitizeHtml(c.body_html), vars, true);
  const footer = footerHtml(r.id);
  const html = `<!doctype html><html lang="pl"><head><meta charset="utf-8"></head>
<body style="margin:0;padding:16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#14222e">
<div style="max-width:620px">
<div style="background:#10314F;color:#ffffff;padding:14px 20px;border-radius:14px 14px 0 0;font-size:16px;font-weight:bold">${escapeHtml(NADAWCA_NAZWA)}</div>
<div style="padding:20px;border:1px solid #e2e8ee;border-top:0;border-radius:0 0 14px 14px">${body}${footer}</div>
</div>
</body></html>`;
  const links = linksFor(r.id);
  const text = `${htmlToText(body)}\n\n--\n${nadawcaLinia()}\nWypis: ${links.page}`;
  return {
    subject,
    html,
    text,
    headers: {
      'List-Unsubscribe': `<${links.api}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
