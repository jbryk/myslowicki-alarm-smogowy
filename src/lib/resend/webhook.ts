import { createHmac, timingSafeEqual } from 'node:crypto';
import { q, one } from '../panel/db';
import { normalizeEmail } from '../wspolne/normalize';

// Webhook Resend (Svix). Weryfikacja własnym HMAC, bez pakietu `svix`.
// Wszystkie zapisy są idempotentne: powtórka tego samego zdarzenia nie dubluje wpisów.

/** Zdarzenia, które zapisujemy w `mail_events` i które zmieniają stan. Pozostałe są ignorowane. */
export const HANDLED_EVENT_TYPES = ['email.bounced', 'email.complained', 'email.suppressed', 'email.failed'] as const;

/** Domena, z której wysyła MAS (adres kontakt@). Webhook dostaje zdarzenia wszystkich wiadomości konta Resend. */
const OWN_DOMAIN = 'myslowicki-alarm-smogowy.pl';

/** Jak długo czekamy (ponowieniami) na zapis wyniku partii. */
const EARLY_WINDOW_MS = 10 * 60 * 1000;

export interface ResendEvent {
  type: string;
  created_at?: string;
  data?: {
    email_id?: string;
    from?: string;
    to?: string[] | string;
    bounce?: { type?: string; message?: string };
  };
}

/** Sprawdza podpis Svix: `svix-id`, `svix-timestamp`, `svix-signature`, tolerancja 5 min. */
export function verifySvix(raw: string, headers: Headers, secret: string): boolean {
  const id = headers.get('svix-id');
  const ts = headers.get('svix-timestamp');
  const sigHeader = headers.get('svix-signature');
  if (!id || !ts || !sigHeader) return false;
  if (!/^\d{1,12}$/.test(ts)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300) return false;
  if (!secret.startsWith('whsec_')) return false;

  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  if (key.length === 0) return false;
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest();

  // Nagłówek może zawierać kilka podpisów (rotacja sekretu): „v1,<sig> v1,<sig2>”.
  for (const part of sigHeader.split(/\s+/)) {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) continue;
    const given = Buffer.from(sig, 'base64');
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  return false;
}

/** Sprawdza kształt zdarzenia (typ tekstowy, dane opcjonalne). */
export function isResendEvent(v: unknown): v is ResendEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as { type?: unknown; data?: unknown };
  return typeof e.type === 'string' && (e.data === undefined || (typeof e.data === 'object' && e.data !== null));
}

/** Czy zdarzenie ma trafić do `mail_events` (i do przetwarzania). */
export function isHandledEvent(event: ResendEvent): boolean {
  return (HANDLED_EVENT_TYPES as readonly string[]).includes(event.type);
}

/** Czy wiadomość wysłał MAS (nadawca w domenie myslowicki-alarm-smogowy.pl albo jej poddomenie). Cudzych zdarzeń nie zapisujemy. */
export function isOwnEvent(event: ResendEvent): boolean {
  const from = event.data?.from;
  if (typeof from !== 'string') return false;
  const address = (/<([^<>]*)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
  const domain = address.slice(address.lastIndexOf('@') + 1);
  return address.includes('@') && (domain === OWN_DOMAIN || domain.endsWith(`.${OWN_DOMAIN}`));
}

function firstEmail(to: string[] | string | undefined): string | null {
  const raw = Array.isArray(to) ? to[0] : to;
  return normalizeEmail(raw);
}

/** Pola do zapisu w `mail_events` (bez treści wiadomości, tylko to, co potrzebne do blokady). */
export function eventLogFields(event: ResendEvent): {
  eventType: string;
  email: string | null;
  resendId: string | null;
  bounceType: string | null;
} {
  return {
    eventType: event.type,
    email: firstEmail(event.data?.to),
    resendId: event.data?.email_id ?? null,
    bounceType: event.data?.bounce?.type ? event.data.bounce.type.toLowerCase() : null,
  };
}

/**
 * Przetwarza zdarzenie (bez zapisu do `mail_events`, to robi route po przetworzeniu).
 * Błąd bazy rzuca wyjątek, żeby Svix ponowił zdarzenie.
 */
export async function handleEvent(event: ResendEvent): Promise<void> {
  if (!isHandledEvent(event)) return;
  const { email, resendId, bounceType } = eventLogFields(event);

  // Zdarzenie potrafi wyprzedzić zapis wyniku partii. Wtedy nie ma jeszcze resend_id, więc błąd = Svix ponowi za chwilę.
  // Tylko dla świeżych zdarzeń: przy przerwanej partii starsze przetwarzamy mimo braku dopasowania, żeby nie przepadły.
  const age = Date.now() - Date.parse(event.created_at ?? '');
  if (resendId && email && age < EARLY_WINDOW_MS) {
    const early = await one<{ id: string }>(
      `select id from campaign_recipients
        where email = $1 and status = 'w_trakcie'
          and not exists (select 1 from campaign_recipients x where x.resend_id = $2)
        limit 1`,
      [email, resendId],
    );
    if (early) throw new Error('Partia jeszcze niezapisana.');
  }

  // Resend nie wysłał, bo adres jest na liście blokad konta. Lista nie podaje pewnej przyczyny,
  // więc oznaczamy tylko odbiorcę: bez blokady kontaktu, bez wpisu o odbiciu i bez wpływu na hamulec.
  if (event.type === 'email.suppressed') {
    if (resendId) {
      await q(
        `update campaign_recipients set status = 'blad', error_kind = 'techniczny', error = 'Adres zablokowany w Resend'
         where resend_id = $1 and error_kind is null`,
        [resendId],
      );
    }
    return;
  }

  if (event.type === 'email.bounced') {
    // Odbicie przejściowe (skrzynka pełna, serwer chwilowo niedostępny): tylko zapis w mail_events.
    if (bounceType !== 'permanent') return;

    if (resendId) {
      await q(
        `update campaign_recipients set status = 'blad', error_kind = 'odbicie', error = 'Trwałe odbicie'
         where resend_id = $1 and error_kind is distinct from 'skarga'`,
        [resendId],
      );
    }
    if (email) {
      const changed = await one<{ email: string }>(
        `update contacts set suppressed_reason = 'odbicie', suppressed_at = now(), updated_at = now()
         where email = $1 and suppressed_reason is null
         returning email`,
        [email],
      );
      if (changed) {
        await q(
          `insert into consent_log (email, contact_id, event, source, detail)
           select email, id, 'odbicie_twarde', 'webhook Resend', 'trwałe odbicie'
           from contacts where email = $1`,
          [email],
        );
      }
    }
    return;
  }

  if (event.type === 'email.complained') {
    if (resendId) {
      await q(
        `update campaign_recipients set status = 'blad', error_kind = 'skarga', error = 'Skarga na wiadomość'
         where resend_id = $1`,
        [resendId],
      );
    }
    if (email) {
      const changed = await one<{ email: string }>(
        `update contacts set suppressed_reason = 'skarga', suppressed_at = now(), consent_marketing = false, updated_at = now()
         where email = $1 and suppressed_reason is distinct from 'skarga'
         returning email`,
        [email],
      );
      if (changed) {
        await q(
          `insert into consent_log (email, contact_id, event, source, detail)
           select email, id, 'skarga', 'webhook Resend', 'skarga na wiadomość'
           from contacts where email = $1`,
          [email],
        );
      }
    }
    return;
  }

  if (event.type === 'email.failed') {
    if (resendId) {
      await q(
        `update campaign_recipients set status = 'blad', error_kind = 'techniczny', error = 'Błąd wysyłki po stronie Resend'
         where resend_id = $1`,
        [resendId],
      );
    }
  }
}
