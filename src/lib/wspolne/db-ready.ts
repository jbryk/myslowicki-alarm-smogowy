// Obsługa brakującej migracji: gdy tabela nie istnieje (błąd Postgres 42P01),
// strona pokazuje komunikat zamiast błędu serwera.

export const MIGRATION_HINT = 'Uruchom migracje w Ustawienia → Baza danych.';

/** True, gdy błąd oznacza brak tabeli (kod 42P01 albo typowy komunikat Postgresa). */
export function isMissingTable(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (!e || typeof e !== 'object') return false;
  if (e.code === '42P01') return true;
  return typeof e.message === 'string' && /relation "[^"]+" does not exist/.test(e.message);
}

/**
 * Wykonuje odczyt z tabelami. Przy braku tabeli zwraca `fallback` i `missing: true`
 * (wtedy pokaż MIGRATION_HINT). Inne błędy idą dalej.
 */
export async function withTables<T>(fn: () => Promise<T>, fallback: T): Promise<{ value: T; missing: boolean }> {
  try {
    return { value: await fn(), missing: false };
  } catch (err) {
    if (isMissingTable(err)) return { value: fallback, missing: true };
    throw err;
  }
}
