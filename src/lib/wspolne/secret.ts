import { createHmac } from 'node:crypto';

const read = (k: string) => process.env[k] ?? (import.meta.env as Record<string, string | undefined>)[k];

/**
 * Sekret aplikacji: wartość zmiennej `name`, a gdy jej nie ma – stały sekret wyprowadzony
 * z DATABASE_URL (HMAC-SHA256), poza produkcją. Dla UNSUB_SECRET w produkcji zmienna jest wymagana.
 * Ustawienie zmiennej później zmienia sekret.
 */
export function appSecret(name: string, minLength = 32): string {
  const own = read(name);
  if (own && own.length >= minLength) return own;
  // Sekret wypisu podpisuje linki w wysłanych mailach. W produkcji musi być jawny, a nie wyprowadzony z bazy:
  // zmiana hasła do bazy nie może po cichu unieważnić wypisów (RFC 8058).
  if (name === 'UNSUB_SECRET' && process.env.NODE_ENV === 'production') {
    throw new Error('Brak UNSUB_SECRET w zmiennych środowiskowych (wymagany w produkcji, min. 32 znaki).');
  }
  const base = read('DATABASE_URL');
  if (!base) throw new Error(`Brak ${name} i DATABASE_URL w zmiennych środowiskowych.`);
  return createHmac('sha256', base).update(`mas:${name}`).digest('hex');
}
