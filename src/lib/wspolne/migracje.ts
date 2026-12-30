import { Pool } from '@neondatabase/serverless';
import { env, one, q } from '../panel/db';

// Migracje bazy (db/migrations/*.sql) wykonywane z aplikacji: z panelu (Ustawienia → Baza danych)
// i automatycznie przy pierwszym logowaniu (ensureMigrated), bo logowanie potrzebuje tabel z migracji 001.
// Każdy plik we własnej transakcji z blokadą doradczą, zapis nazwy w schema_migrations.

const SQL_FILES = import.meta.glob('/db/migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

export const MIGRATIONS = Object.entries(SQL_FILES)
  .map(([path, sql]) => ({ name: path.split('/').pop() ?? path, sql: String(sql) }))
  .filter((m) => /^\d{3}_[a-z0-9_]+\.sql$/.test(m.name))
  .sort((a, b) => a.name.localeCompare(b.name));

const LOCK_KEY = 'schema_migrations';
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function connectionString(): string {
  const url = env('DATABASE_URL_UNPOOLED') || env('DATABASE_URL');
  if (!url) throw new Error('Brak DATABASE_URL – podłącz bazę Neon w Vercel.');
  return url;
}

export async function withPool<T>(fn: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: connectionString() });
  try {
    return await fn(pool);
  } finally {
    await pool.end().catch(() => {});
  }
}

export async function appliedRows(pool: Pool): Promise<{ name: string; applied_at: string }[]> {
  try {
    const res = await pool.query('select name, applied_at from schema_migrations order by name');
    return res.rows.map((r) => ({ name: String(r.name), applied_at: new Date(r.applied_at).toISOString() }));
  } catch (err) {
    if ((err as { code?: string })?.code === '42P01') return [];
    throw err;
  }
}

export interface MigrationResult {
  ok: boolean;
  applied: string[];
  baselined: string[];
  error?: string;
}

/** Wykonuje oczekujące migracje. Bezpieczne przy równoległych wywołaniach (blokada doradcza). */
export async function runPendingMigrations(): Promise<MigrationResult> {
  const applied: string[] = [];
  const baselined: string[] = []; // zostawione w kształcie wyniku; w bazie MAS nie ma migracji „z wdrożenia ręcznego”
  try {
    return await withPool(async (pool) => {
      await pool.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
      const done = new Set((await appliedRows(pool)).map((a) => a.name));

      for (const m of MIGRATIONS) {
        if (done.has(m.name)) continue;
        const client = await pool.connect();
        try {
          await client.query('begin');
          await client.query('select pg_advisory_xact_lock(hashtext($1))', [LOCK_KEY]);
          const again = await client.query('select 1 from schema_migrations where name = $1', [m.name]);
          if (again.rows.length > 0) {
            await client.query('rollback');
            continue;
          }
          await client.query(m.sql);
          applied.push(m.name);
          await client.query('insert into schema_migrations (name) values ($1)', [m.name]);
          await client.query('commit');
        } catch (err) {
          await client.query('rollback').catch(() => {});
          return { ok: false, applied, baselined, error: `Błąd w ${m.name}: ${errMsg(err)}` };
        } finally {
          client.release();
        }
      }
      return { ok: true, applied, baselined };
    });
  } catch (err) {
    return { ok: false, applied, baselined, error: `Nie udało się uruchomić migracji: ${errMsg(err)}` };
  }
}

let migrated: Promise<void> | null = null;

/**
 * Pierwszy administrator. Gdy tabela users jest pusta i ustawiona jest zmienna PANEL_ADMIN_EMAIL,
 * zakładamy konto administratora (bez hasła). Hasło ustawia sam właściciel adresu przez link „Nie pamiętasz hasła?”
 * (wysyłany na ten e-mail), więc nikt inny nie przejmie konta. Gdy są już jacyś członkowie zespołu, nic nie robi.
 */
export async function bootstrapAdmin(): Promise<void> {
  const email = (env('PANEL_ADMIN_EMAIL') ?? '').trim().toLowerCase();
  if (!email) return;
  const count = await one<{ n: number }>('select count(*)::int as n from users');
  if ((count?.n ?? 0) > 0) return;
  await q(
    "insert into users (email, name, role, active) values ($1, '', 'admin', true) on conflict (email) do nothing",
    [email],
  );
}

/**
 * Raz na instancję: wykonuje oczekujące migracje (gdy brakuje najnowszej) i zakłada pierwszego administratora.
 * Błąd nie blokuje dalszej pracy; przy następnym żądaniu spróbuje ponownie.
 */
export function ensureMigrated(): Promise<void> {
  if (!migrated) {
    migrated = (async () => {
      const last = MIGRATIONS[MIGRATIONS.length - 1]?.name;
      if (last) {
        const has = await withPool(async (pool) => (await appliedRows(pool)).some((r) => r.name === last));
        if (!has) {
          const res = await runPendingMigrations();
          if (!res.ok) throw new Error(res.error);
        }
      }
      await bootstrapAdmin();
    })().catch((err) => {
      console.error('Migracje:', errMsg(err));
      migrated = null;
    });
  }
  return migrated ?? Promise.resolve();
}
