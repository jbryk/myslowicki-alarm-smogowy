// Migracje bazy panelu MAS (Neon Postgres).
// Użycie: DATABASE_URL=... node scripts/db-migrate.mjs
// (lokalnie: `npx vercel env pull .env.local` w kopii projektu, potem `node --env-file=.env.local scripts/db-migrate.mjs`)
import { readdir, readFile } from 'node:fs/promises';
import { Pool } from '@neondatabase/serverless';

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error('Brak DATABASE_URL');
  process.exit(1);
}

const pool = new Pool({ connectionString: url });
const dir = new URL('../db/migrations/', import.meta.url);

await pool.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
const done = new Set((await pool.query('select name from schema_migrations')).rows.map((r) => r.name));
const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();

for (const file of files) {
  if (done.has(file)) continue;
  const sql = await readFile(new URL(file, dir), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(sql);
    await client.query('insert into schema_migrations (name) values ($1)', [file]);
    await client.query('commit');
    console.log('✓', file);
  } catch (err) {
    await client.query('rollback');
    console.error('✗', file, err.message);
    process.exitCode = 1;
    break;
  } finally {
    client.release();
  }
}
await pool.end();
