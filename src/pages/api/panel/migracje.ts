import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../lib/panel/auth';
import { MIGRATIONS, appliedRows, runPendingMigrations, withPool } from '../../../lib/wspolne/migracje';

// Migracje bazy z panelu (tylko administrator). Logika w src/lib/wspolne/migracje.ts.
export const prerender = false;

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const GET: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  if (auth.user.role !== 'admin') return json({ error: 'Tylko administrator może zarządzać bazą.' }, 403);
  try {
    const applied = await withPool((pool) => appliedRows(pool));
    const done = new Set(applied.map((a) => a.name));
    const pending = MIGRATIONS.map((m) => m.name).filter((n) => !done.has(n));
    return json({ applied, pending, total: MIGRATIONS.length });
  } catch (err) {
    return json({ error: `Nie udało się odczytać migracji: ${errMsg(err)}` }, 500);
  }
};

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  if (auth.user.role !== 'admin') return json({ error: 'Tylko administrator może uruchamiać migracje.' }, 403);

  const res = await runPendingMigrations();
  return json(res, res.ok ? 200 : 500);
};
