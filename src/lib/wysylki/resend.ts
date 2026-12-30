import { env } from '../panel/db';

// Wysyłka partii przez Resend (POST /emails/batch). Partia = jedno wywołanie, max 100 wiadomości.
// Idempotency-Key = id partii z campaign_batches, więc ponowienie tej samej partii nie wysyła drugi raz.
// Zakładane (do potwierdzenia w dokumentacji Resend): obsługa Idempotency-Key w batch, pole headers, reply_to jako tekst.

export const BATCH_MAX = 100;
const API_URL = 'https://api.resend.com/emails/batch';
const MIN_GAP_MS = 600; // ~1,6 żądania na sekundę, poniżej limitu Resend
const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 20_000;

export interface OutMail {
  from: string;
  replyTo?: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

export type BatchResult =
  | { ok: true; ids: string[] }
  | { ok: false; retryable: boolean; status: number; error: string };

let lastRequestAt = 0;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Usuwa adresy e-mail z tekstu błędu (błędy trafiają do bazy i do odpowiedzi API). */
function scrub(text: string): string {
  return text.replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '[adres]').slice(0, 300);
}

function payload(m: OutMail) {
  return {
    from: m.from,
    to: [m.to],
    subject: m.subject,
    html: m.html,
    text: m.text,
    ...(m.replyTo ? { reply_to: m.replyTo } : {}),
    headers: m.headers,
  };
}

/**
 * Wysyła partię. Zwraca identyfikatory w tej samej kolejności co `mails`.
 * Błąd sieci lub timeout rzuca wyjątek (wywołujący zostawia partię jako „zlecona” i ponawia ją później).
 * 429 i 5xx są ponawiane z tym samym kluczem. Inne 4xx to błąd bez ponawiania.
 */
export async function sendBatch(mails: OutMail[], idempotencyKey: string): Promise<BatchResult> {
  if (mails.length === 0 || mails.length > BATCH_MAX) {
    return { ok: false, retryable: false, status: 0, error: `Partia musi mieć od 1 do ${BATCH_MAX} wiadomości.` };
  }
  const apiKey = env('RESEND_API_KEY');
  if (!apiKey) return { ok: false, retryable: false, status: 0, error: 'Brak zmiennej RESEND_API_KEY w Vercel. Wysyłka jest wyłączona.' };

  const body = JSON.stringify(mails.map(payload));

  for (let attempt = 1; ; attempt++) {
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();

    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { data?: { id?: string }[] } | null;
      const ids = Array.isArray(data?.data) ? data.data.map((d) => String(d?.id ?? '')) : [];
      return { ok: true, ids };
    }

    const retryable = res.status === 429 || res.status >= 500;
    const text = scrub(await res.text().catch(() => ''));
    if (retryable && attempt < MAX_ATTEMPTS) {
      await sleep(attempt * 1500);
      continue;
    }
    console.error('Resend batch', res.status, retryable ? 'ponowienie wyczerpane' : 'odrzucona');
    return { ok: false, retryable, status: res.status, error: text || `HTTP ${res.status}` };
  }
}
