import { createHmac, timingSafeEqual } from 'node:crypto';
import { appSecret } from './secret';

// Token wypisu z listy: `<contact_id>.<HMAC-SHA256(UNSUB_SECRET, contact_id)>`.
// Bez zapisu w bazie. Zmiana UNSUB_SECRET unieważnia wszystkie wysłane linki.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/i;

function secret(): string {
  return appSecret('UNSUB_SECRET', 32);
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
