import { createHmac } from 'node:crypto';

const read = (k: string) => process.env[k] ?? (import.meta.env as Record<string, string | undefined>)[k];

/**
 * Sekret aplikacji: wartość zmiennej `name`, a gdy jej nie ma – stały sekret wyprowadzony
 * z DATABASE_URL (HMAC-SHA256).
 * Ustawienie zmiennej później zmienia sekret.
 */
export function appSecret(name: string, minLength = 32): string {
  const own = read(name);
  if (own && own.length >= minLength) return own;
  const base = read('DATABASE_URL');
  if (!base) throw new Error(`Brak ${name} i DATABASE_URL w zmiennych środowiskowych.`);
  return createHmac('sha256', base).update(`mas:${name}`).digest('hex');
}
