import { neon, Pool, types } from '@neondatabase/serverless';

// Daty i znaczniki czasu zostawiamy jako tekst ISO (łatwe porównania, bez przesunięć strefy).
const asText = (v: string) => v;
types.setTypeParser(1082, asText); // date
types.setTypeParser(1114, asText); // timestamp
types.setTypeParser(1184, (v: string) => v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')); // timestamptz → ISO 8601

// Połączenie z bazą panelu (Neon Postgres, podpięty do projektu w Vercel → Storage).
export const env = (key: string): string | undefined =>
  process.env[key] ?? (import.meta.env as Record<string, string | undefined>)[key];

let client: ReturnType<typeof neon> | null = null;

export function db() {
  if (!client) {
    const url = env('DATABASE_URL');
    if (!url) throw new Error('Brak DATABASE_URL – podłącz bazę Neon w Vercel.');
    client = neon(url, { types });
  }
  return client;
}

/** Zapytanie z parametrami $1, $2… – zwraca wiersze. */
export async function q<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db().query(text, params)) as T[];
}

export async function one<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}

export interface User {
  id: string;
  email: string;
  name: string;
  title: string;
  phone: string;
  role: 'admin' | 'member';
  active: boolean;
}

/** Losowy, nie do zgadnięcia ciąg (base62-podobny). */
export function randomToken(length = 14) {
  const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface Tx {
  query: (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
}

/** Transakcja na osobnym połączeniu (blokady „for update”, zmiany, które muszą iść razem). */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const url = env('DATABASE_URL_UNPOOLED') || env('DATABASE_URL');
  if (!url) throw new Error('Brak DATABASE_URL.');
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    await client.query('begin');
    const out = await fn(client as unknown as Tx);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}
