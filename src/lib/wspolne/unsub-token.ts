import { createHmac, timingSafeEqual } from 'node:crypto';
import { env, one } from '../panel/db';

// Token wypisu z listy: `<contact_id>.<HMAC-SHA256(UNSUB_SECRET, contact_id)>`.
// Klucz: zmienna UNSUB_SECRET albo losowy z tabeli app_secrets (migracja 004). Jego zmiana unieważnia wysłane linki.
// Przed unsubToken/verifyUnsubToken trzeba raz wywołać loadUnsubSecret().

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/i;

let cached: string | null = null;

/** Wczytuje klucz podpisu (raz na instancję). Rzuca błąd, gdy go nie ma, żeby nie wysłać maili bez działającego wypisu. */
export async function loadUnsubSecret(): Promise<void> {
  if (cached) return;
  const own = env('UNSUB_SECRET');
  if (own && own.length >= 32) {
    cached = own;
    return;
  }
  const row = await one<{ value: string }>("select value from app_secrets where name = 'UNSUB_SECRET'");
  if (!row || row.value.length < 32) throw new Error('Brak klucza linków wypisu. Uruchom migracje: Ustawienia → Baza danych.');
  cached = row.value;
}

function secret(): string {
  if (!cached) throw new Error('Klucz linków wypisu nie został wczytany (loadUnsubSecret).');
  return cached;
}

function sign(contactId: string): string {
  return createHmac('sha256', secret()).update(contactId).digest('hex');
}

/** Token wypisu dla kontaktu. Rzuca błąd, gdy id nie jest UUID. */
export function unsubToken(contactId: string): string {
  if (!UUID_RE.test(contactId)) throw new Error('unsubToken: id kontaktu nie jest UUID.');
  return `${contactId}.${sign(contactId)}`;
}

/** Sprawdza token i zwraca id kontaktu, albo null dla błędnego lub podrobionego tokenu. */
export function verifyUnsubToken(token: string): string | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const dot = token.lastIndexOf('.');
  if (dot < 0) return null;
  const contactId = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  if (!UUID_RE.test(contactId) || !HEX64_RE.test(mac)) return null;
  const expected = Buffer.from(sign(contactId), 'hex');
  const given = Buffer.from(mac, 'hex');
  if (expected.length !== given.length) return null;
  return timingSafeEqual(expected, given) ? contactId : null;
}
