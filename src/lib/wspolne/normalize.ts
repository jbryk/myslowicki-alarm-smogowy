import { createHash } from 'node:crypto';
import { appSecret } from './secret';

// Wspólne narzędzia tekstowe dla formularza, kontaktów, wysyłek i zapytań.

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Adres e-mail: przycięcie, małe litery, sprawdzenie formatu i długości. Zwraca null, gdy niepoprawny. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (!v || v.length > 254) return null;
  const at = v.lastIndexOf('@');
  if (at < 1 || at > 64) return null;
  if (/^\.|\.\.|\.@/.test(v)) return null;
  if (!EMAIL_RE.test(v)) return null;
  return v;
}

/**
 * Tekst z wejścia: usuwa znaki sterujące (poza zwykłymi białymi znakami), przycina i ogranicza długość.
 * Zwraca null dla pustego lub nie-tekstowego wejścia.
 */
export function clampText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const cleaned = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, max);
}

/** Ucieczka znaków HTML (do wstawiania tekstu użytkownika w mailach i stronach). */
export function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function ipSalt(): string {
  return appSecret('IP_SALT', 16);
}

/**
 * Skrót sha256 z solą (IP_SALT). `kind` oddziela przestrzenie wartości (np. 'ip', 'email').
 * Do limitów i logów używaj tylko skrótu, nigdy surowego IP ani e-maila.
 */
export function hashWithSalt(kind: string, value: string): string {
  return createHash('sha256').update(`${ipSalt()}|${kind}|${value}`).digest('hex');
}
