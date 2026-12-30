import type { AstroCookies } from 'astro';
import { json, panelApi } from '../panel/auth';
import type { User } from '../panel/db';
import { isMissingTable, MIGRATION_HINT } from '../wspolne/db-ready';

// Wspólne narzędzia API wysyłek: wyłącznie administrator, błędy po polsku, wejście JSON.

export class WysylkiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Jawny typ zamiast `as const` (patrz panelApi w panel/auth.ts): inaczej `'error' in` nie zawęża typu.
export type AdminAuth = { readonly user: User } | { readonly error: Response };

/** Sesja + pochodzenie + rola admin. Zwraca { user } albo { error } (gotową odpowiedź). */
export async function adminApi(ctx: { request: Request; cookies: AstroCookies }): Promise<AdminAuth> {
  const auth = await panelApi(ctx);
  if ('error' in auth) return { error: auth.error };
  if (auth.user.role !== 'admin') {
    return { error: json({ error: 'Tylko administrator może zarządzać wysyłkami.' }, 403) };
  }
  return { user: auth.user };
}

/** Zamienia wyjątek na odpowiedź JSON. Brak tabel = komunikat o migracjach (503). */
export function errorResponse(err: unknown): Response {
  if (err instanceof WysylkiError) return json({ error: err.message }, err.status);
  if (isMissingTable(err)) return json({ error: MIGRATION_HINT, code: 'migracje' }, 503);
  console.error('Wysyłki: błąd operacji', (err as Error)?.name ?? 'Error');
  return json({ error: 'Nie udało się wykonać operacji. Spróbuj ponownie.' }, 500);
}

/** Odczyt JSON z ciała żądania; niepoprawne dane = 400. */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const p = await request.json().catch(() => null);
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new WysylkiError('Nieprawidłowe dane.', 400);
  return p as Record<string, unknown>;
}

export function requireUuid(v: unknown, what = 'identyfikator'): string {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new WysylkiError(`Nieprawidłowy ${what}.`, 400);
  return v;
}

/** Liczba całkowita z zakresu; wartość spoza zakresu lub nie-liczba daje domyślną. */
export function intParam(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
