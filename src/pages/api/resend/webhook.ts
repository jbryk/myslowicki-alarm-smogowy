import type { APIRoute } from 'astro';
import { env, one, q } from '../../../lib/panel/db';
import { eventLogFields, handleEvent, isHandledEvent, isOwnEvent, isResendEvent, verifySvix } from '../../../lib/resend/webhook';

// Webhook Resend → https://myslowicki-alarm-smogowy.pl/api/resend/webhook
// Zdarzenia: email.bounced, email.complained, email.suppressed, email.failed (reszta jest ignorowana, bez zapisu).
// Zdarzenia wiadomości spoza domeny MAS są pomijane bez zapisu.
// Kolejność: podpis → deduplikacja po svix-id → przetwarzanie → dopiero potem zapis w mail_events.
// Gdy przetwarzanie się nie uda, zwracamy 500, a Svix ponowi zdarzenie.
export const prerender = false;

const MAX_BODY = 64 * 1024;

export const POST: APIRoute = async ({ request }) => {
  const secret = env('RESEND_WEBHOOK_SECRET');
  if (!secret) {
    console.error('resend/webhook: brak RESEND_WEBHOOK_SECRET');
    return new Response('Brak konfiguracji webhooka.', { status: 500 });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY) return new Response('Za duże żądanie.', { status: 413 });
  if (!verifySvix(raw, request.headers, secret)) {
    return new Response('Błędny podpis.', { status: 400 });
  }

  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    return new Response('Niepoprawny JSON.', { status: 400 });
  }
  if (!isResendEvent(event)) return new Response('Niepoprawne zdarzenie.', { status: 400 });

  // Zdarzenia spoza listy nie są zapisywane ani przetwarzane.
  if (!isHandledEvent(event) || !isOwnEvent(event)) return new Response('ok', { status: 200 });

  const svixId = request.headers.get('svix-id') ?? '';
  try {
    const seen = await one<{ svix_id: string }>(`select svix_id from mail_events where svix_id = $1`, [svixId]);
    if (seen) return new Response('ok', { status: 200 });

    await handleEvent(event);

    const f = eventLogFields(event);
    await q(
      `insert into mail_events (svix_id, event_type, email, resend_id, bounce_type)
       values ($1, $2, $3, $4, $5)
       on conflict (svix_id) do nothing`,
      [svixId, f.eventType, f.email, f.resendId, f.bounceType],
    );
  } catch (err) {
    // Bez adresów e-mail w logach: tylko kod błędu.
    console.error('resend/webhook: błąd przetwarzania', (err as { code?: string })?.code ?? 'nieznany');
    return new Response('Błąd przetwarzania.', { status: 500 });
  }

  return new Response('ok', { status: 200 });
};
