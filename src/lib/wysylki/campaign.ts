import { loadUnsubSecret } from '../wspolne/unsub-token';
import { env, one, q, withTx } from '../panel/db';
import {
  marketabilityReason,
  REQUIRE_CONSENT,
  SKIP_REASON_LABELS,
  type ContactCategory,
  type SuppressedReason,
} from '../kontakty/model';
import { clampText, normalizeEmail } from '../wspolne/normalize';
import { BATCH_MAX, sendBatch, type BatchResult, type OutMail } from './resend';
import {
  defaultReplyTo,
  hashCampaignContent,
  marketingFrom,
  renderCampaign,
  type CampaignContent,
} from './compose';
import { sanitizeHtml, htmlToText } from './sanitize';
import { intParam, WysylkiError } from './guard';

// Cykl życia kampanii: szkic → potwierdzona → wysylana → zakonczona (z wstrzymana/anulowana).
// Potwierdzenie zamraża treść (skrót) i listę odbiorców. Porcja wysyła partiami po max 100 (Resend batch).

export type CampaignStatus = 'szkic' | 'potwierdzona' | 'wysylana' | 'wstrzymana' | 'zakonczona' | 'anulowana';

export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  szkic: 'Szkic',
  potwierdzona: 'Potwierdzona',
  wysylana: 'Wysyłana',
  wstrzymana: 'Wstrzymana',
  zakonczona: 'Zakończona',
  anulowana: 'Anulowana',
};

export interface CampaignRow extends CampaignContent {
  id: string;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  name: string;
  daily_limit: number;
  status: CampaignStatus;
  content_hash: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  recipients_total: number;
  lock_until: string | null;
  stop_reason: string | null;
  finished_at: string | null;
}

export type PorcjaReason = 'limit_dzienny' | 'hamulec' | 'zablokowana' | 'brak_adresow' | 'trwa' | 'blad_sieci';

export interface PorcjaResult {
  status: CampaignStatus;
  wyslano: number;
  bledy: number;
  zostalo: number;
  powod?: PorcjaReason;
}

export interface CampaignInput {
  name: string;
  subject: string;
  body_html: string;
  reply_to: string | null;
  daily_limit: number;
}

type ErrorKind = 'odbicie' | 'skarga' | 'wypis' | 'wycofana_zgoda' | 'techniczny' | 'walidacja';

const CAMPAIGN_COLS = `id, created_at, updated_at, created_by, name, subject, body_html, reply_to, daily_limit,
  status, content_hash, confirmed_at, confirmed_by, recipients_total, lock_until, stop_reason, finished_at`;

/** Warunek marketowalności dla tabeli `contacts` z aliasem `c` (zgodny z marketabilityReason). */
const MARKETABLE_SQL = `${REQUIRE_CONSENT ? 'c.consent_marketing' : "(c.consent_marketing or c.category not in ('nieprzypisany','mieszkaniec'))"} and c.unsubscribed_at is null and c.suppressed_reason is null
  and c.category not in ('prywatny','do_usuniecia')`;

/** Początek bieżącego dnia w Europe/Warsaw jako timestamptz. */
const WARSAW_MIDNIGHT = `(date_trunc('day', now() at time zone 'Europe/Warsaw') at time zone 'Europe/Warsaw')`;

const HAMULEC_MIN_SENT = 100;
const HAMULEC_RATIO_PERCENT = 5;
const PORCJA_LOOP_GUARD = 20;

export function dailyCap(): number {
  const n = Number.parseInt(env('MARKETING_DAILY_CAP') ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 3000;
}

export async function getCampaign(id: string): Promise<CampaignRow | null> {
  return one<CampaignRow>(`select ${CAMPAIGN_COLS} from campaigns where id = $1`, [id]);
}

export async function listCampaigns(limit: number, offset: number): Promise<(CampaignRow & { total_sent: number })[]> {
  return q<CampaignRow & { total_sent: number }>(
    `select ${CAMPAIGN_COLS},
            (select count(*)::int from campaign_recipients r where r.campaign_id = campaigns.id and r.status = 'wyslany') as total_sent
       from campaigns order by created_at desc limit ${intParam(limit, 50, 1, 200)} offset ${intParam(offset, 0, 0, 1_000_000)}`,
  );
}

/** Pola z formularza. `partial` = PATCH (tylko podane klucze). Treść jest czyszczona allowlistą. */
export function parseCampaignInput(p: Record<string, unknown>, partial: boolean): Partial<CampaignInput> {
  const out: Partial<CampaignInput> = {};
  if (!partial || 'name' in p) {
    const v = clampText(p.name, 200);
    if (!v) throw new WysylkiError('Podaj nazwę wysyłki.');
    out.name = v;
  }
  if (!partial || 'subject' in p) {
    const v = clampText(p.subject, 200);
    if (!v) throw new WysylkiError('Podaj temat wiadomości.');
    out.subject = v.replace(/[\r\n]+/g, ' ');
  }
  if (!partial || 'body_html' in p) {
    const clean = sanitizeHtml(clampText(p.body_html, 100_000) ?? '');
    if (!htmlToText(clean)) throw new WysylkiError('Treść wiadomości jest pusta.');
    out.body_html = clean;
  }
  if (!partial || 'reply_to' in p) {
    const raw = clampText(p.reply_to, 254);
    if (!raw) {
      out.reply_to = null;
    } else {
      const email = normalizeEmail(raw);
      if (!email) throw new WysylkiError('Nieprawidłowy adres odpowiedzi.');
      out.reply_to = email;
    }
  }
  if (!partial || 'daily_limit' in p) out.daily_limit = intParam(p.daily_limit, 250, 1, 20000);
  return out;
}

export async function createCampaign(data: Partial<CampaignInput>, actorId: string): Promise<string> {
  if (!data.name || !data.subject || !data.body_html) throw new WysylkiError('Uzupełnij nazwę, temat i treść.');
  const row = await one<{ id: string }>(
    `insert into campaigns (name, subject, body_html, reply_to, daily_limit, created_by)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [data.name, data.subject, data.body_html, data.reply_to ?? null, data.daily_limit ?? 250, actorId],
  );
  if (!row) throw new WysylkiError('Nie udało się zapisać wysyłki.', 500);
  return row.id;
}

/** Kopia wysyłki jako nowy szkic: treść i ustawienia, a na życzenie także zaznaczeni odbiorcy. */
export async function duplicateCampaign(id: string, withRecipients: boolean, actorId: string): Promise<string> {
  const row = await one<{ id: string }>(
    `with n as (
       insert into campaigns (name, subject, body_html, reply_to, daily_limit, created_by)
       select left('Kopia: ' || name, 200), subject, body_html, reply_to, daily_limit, $2::uuid from campaigns where id = $1
       returning id
     ), s as (
       insert into campaign_selection (campaign_id, contact_id)
       select n.id, x.contact_id from n cross join campaign_selection x where x.campaign_id = $1 and $3::boolean
     )
     select id from n`,
    [id, actorId, withRecipients],
  );
  if (!row) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
  return row.id;
}

/** Anulowanie: reszta adresów nie dostanie wiadomości. Trwającą wysyłkę trzeba najpierw wstrzymać. */
export async function cancelCampaign(id: string): Promise<void> {
  const row = await one<{ id: string }>(
    `with c as (
       update campaigns set status = 'anulowana', stop_reason = 'anulowana ręcznie', finished_at = now(), updated_at = now()
        where id = $1 and status in ('potwierdzona', 'wstrzymana') and (lock_until is null or lock_until < now()) returning id
     ), b as (
       update campaign_batches b set status = 'blad', last_error = 'wysyłka anulowana', updated_at = now()
         from c where b.campaign_id = c.id and b.status = 'zlecona'
     ), r as (
       update campaign_recipients r
          set status = case r.status when 'czeka' then 'pominiety' else 'blad' end,
              error_kind = case r.status when 'czeka' then r.error_kind else 'techniczny' end,
              error = case r.status when 'czeka' then 'wysyłka anulowana' else 'wynik nieznany: przerwane połączenie z Resend, potem anulowanie' end
         from c where r.campaign_id = c.id and r.status in ('czeka', 'w_trakcie')
     )
     select id from c`,
    [id],
  );
  if (!row) throw new WysylkiError('Nie można anulować. Najpierw wstrzymaj wysyłkę i poczekaj, aż skończy się bieżąca porcja.', 409);
}

export interface RecipientResult {
  email: string;
  name: string | null;
  contact_id: string | null;
  status: 'czeka' | 'w_trakcie' | 'wyslany' | 'blad' | 'pominiety';
  error_kind: string | null;
  error: string | null;
  sent_at: string | null;
}

/** Wynik dla każdego adresu, błędy na początku. */
export async function campaignResults(id: string, limit = 1000): Promise<RecipientResult[]> {
  return q<RecipientResult>(
    `select r.email, c.name, r.contact_id, r.status, r.error_kind, r.error, r.sent_at
       from campaign_recipients r left join contacts c on c.id = r.contact_id
      where r.campaign_id = $1
      order by case r.status when 'blad' then 0 when 'pominiety' then 1 when 'w_trakcie' then 2 when 'czeka' then 3 else 4 end, r.email
      limit ${intParam(limit, 1000, 1, 5000)}`,
    [id],
  );
}

/** Edycja tylko w szkicu. */
export async function updateCampaign(id: string, p: Record<string, unknown>): Promise<void> {
  const cur = await getCampaign(id);
  if (!cur) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
  if (cur.status !== 'szkic') throw new WysylkiError('Wysyłkę można edytować tylko w szkicu. Najpierw cofnij potwierdzenie.', 409);
  const m = { ...cur, ...parseCampaignInput(p, true) };
  const row = await one<{ id: string }>(
    `update campaigns set name = $2, subject = $3, body_html = $4, reply_to = $5, daily_limit = $6, updated_at = now()
      where id = $1 and status = 'szkic' returning id`,
    [id, m.name, m.subject, m.body_html, m.reply_to, m.daily_limit],
  );
  if (!row) throw new WysylkiError('Wysyłka została już potwierdzona. Odśwież stronę.', 409);
}

/**
 * Potwierdzenie: sprawdza skrót treści, zamraża odbiorców (zaznaczenie ∩ warunek wysyłki).
 * Kontakty prywatne i do usunięcia nie trafiają do listy.
 */
export async function confirmCampaign(id: string, expectedHash: string, actorId: string): Promise<{ total: number }> {
  return withTx(async (tx) => {
    const locked = await tx.query(`select ${CAMPAIGN_COLS} from campaigns where id = $1 for update`, [id]);
    const c = locked.rows[0] as CampaignRow | undefined;
    if (!c) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
    if (c.status !== 'szkic') throw new WysylkiError('Wysyłka jest już potwierdzona.', 409);
    const hash = hashCampaignContent(c);
    if (hash !== expectedHash) {
      throw new WysylkiError('Treść zmieniła się od podglądu. Odśwież stronę i potwierdź ponownie.', 409);
    }
    await tx.query(
      `update campaigns set status = 'potwierdzona', content_hash = $2, confirmed_at = now(), confirmed_by = $3, updated_at = now()
        where id = $1`,
      [id, hash, actorId],
    );
    const ins = await tx.query(
      `insert into campaign_recipients (campaign_id, contact_id, email)
       select $1::uuid, c.id, c.email from campaign_selection s join contacts c on c.id = s.contact_id
        where s.campaign_id = $1 and ${MARKETABLE_SQL}
       on conflict (campaign_id, email) do nothing`,
      [id],
    );
    const total = ins.rowCount ?? 0;
    // Wyjątek cofa całą transakcję (status wraca do szkicu).
    if (total === 0) throw new WysylkiError('Brak odbiorców spełniających warunek wysyłki.', 400);
    await tx.query(`update campaigns set recipients_total = $2 where id = $1`, [id, total]);
    return { total };
  });
}

/** Cofnięcie potwierdzenia: tylko gdy nic jeszcze nie zostało wysłane. Usuwa niewysłanych odbiorców. */
export async function unconfirmCampaign(id: string): Promise<void> {
  await withTx(async (tx) => {
    const locked = await tx.query(`select status from campaigns where id = $1 for update`, [id]);
    const status = locked.rows[0]?.status as CampaignStatus | undefined;
    if (!status) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
    if (status !== 'potwierdzona' && status !== 'wstrzymana') {
      throw new WysylkiError('Potwierdzenia nie można cofnąć po rozpoczęciu wysyłki.', 409);
    }
    const started = await tx.query(
      `select 1 from campaign_recipients where campaign_id = $1 and status <> 'czeka' limit 1`,
      [id],
    );
    if (started.rows.length) throw new WysylkiError('Część wiadomości już wysłano. Nie można cofnąć potwierdzenia.', 409);
    await tx.query(`delete from campaign_recipients where campaign_id = $1 and status = 'czeka'`, [id]);
    await tx.query(
      `update campaigns set status = 'szkic', content_hash = null, confirmed_at = null, confirmed_by = null,
              recipients_total = 0, stop_reason = null, updated_at = now()
        where id = $1`,
      [id],
    );
  });
}

/**
 * Trwałe usunięcie wysyłki razem z listą odbiorców (kaskada). Wymaga dokładnej nazwy, żeby nie skasować innej.
 * Tylko szkic, zakończona albo anulowana. Dziennik zgód i blokady kontaktów zostają.
 */
export async function deleteCampaign(id: string, name: unknown): Promise<void> {
  const cur = await getCampaign(id);
  if (!cur) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
  if (name !== cur.name) throw new WysylkiError('Podaj dokładną nazwę wysyłki, żeby ją usunąć.', 400);
  const row = await one<{ id: string }>(
    `delete from campaigns where id = $1 and name = $2 and status in ('szkic', 'zakonczona', 'anulowana') returning id`,
    [id, cur.name],
  );
  if (!row) throw new WysylkiError('Nie można usunąć wysyłki, która jest w toku.', 409);
}

export async function pauseCampaign(id: string): Promise<void> {
  const row = await one<{ id: string }>(
    `update campaigns set status = 'wstrzymana', stop_reason = 'pauza ręczna', updated_at = now()
      where id = $1 and status in ('potwierdzona', 'wysylana') returning id`,
    [id],
  );
  if (!row) throw new WysylkiError('Wysyłki nie można teraz wstrzymać.', 409);
}

export async function resumeCampaign(id: string): Promise<CampaignStatus> {
  const row = await one<{ status: CampaignStatus }>(
    `update campaigns set status = case when exists (
                select 1 from campaign_recipients r where r.campaign_id = $1 and r.status <> 'czeka')
              then 'wysylana' else 'potwierdzona' end,
            stop_reason = null, brake_since = now(), updated_at = now()
      where id = $1 and status = 'wstrzymana' returning status`,
    [id],
  );
  if (!row) throw new WysylkiError('Wysyłka nie jest wstrzymana.', 409);
  return row.status;
}

/**
 * Wpisuje odbicia odczytane z panelu Resend (`odbicie`) albo adresy z domen bez poczty (`domena`).
 * Blokuje kontakty i oznacza odbiorców tej kampanii. Powtórzenie niczego nie dubluje.
 */
export async function recordBounces(
  id: string,
  emails: string[],
  powod: 'odbicie' | 'domena',
  actorId: string,
): Promise<{ contacts: number; recipients: number }> {
  if (!(await getCampaign(id))) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
  const detail = powod === 'odbicie' ? 'trwałe odbicie' : 'domena nie przyjmuje poczty';
  const blocked = await q<{ id: string }>(
    `with u as (
       update contacts set suppressed_reason = 'odbicie', suppressed_at = now(), updated_at = now()
        where email = any($1::text[]) and suppressed_reason is null returning id, email
     ), l as (
       insert into consent_log (email, contact_id, event, source, actor_id, detail)
       select email, id, 'odbicie_twarde', 'panel wysyłek', $2::uuid, $3::text from u
     )
     select id from u`,
    [emails, actorId, detail],
  );
  const rows =
    powod === 'odbicie'
      ? await q<{ id: string }>(
          `update campaign_recipients set status = 'blad', error_kind = 'odbicie', error = 'Trwałe odbicie'
            where campaign_id = $1 and email = any($2::text[]) and status = 'wyslany' returning id`,
          [id, emails],
        )
      : await q<{ id: string }>(
          `update campaign_recipients set status = 'pominiety', error_kind = 'walidacja', error = 'Domena nie przyjmuje poczty.'
            where campaign_id = $1 and email = any($2::text[]) and status = 'czeka' returning id`,
          [id, emails],
        );
  return { contacts: blocked.length, recipients: rows.length };
}

export async function campaignStats(id: string) {
  const rows = await q<{ status: string; error_kind: string | null; n: number }>(
    `select status, error_kind, count(*)::int as n from campaign_recipients where campaign_id = $1 group by 1, 2`,
    [id],
  );
  const byStatus: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  for (const r of rows) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + r.n;
    if (r.error_kind) byKind[r.error_kind] = (byKind[r.error_kind] ?? 0) + r.n;
  }
  const today = await one<{ camp: number; total: number }>(
    `select (select count(*)::int from campaign_recipients r
              where r.campaign_id = $1 and r.status = 'wyslany' and r.sent_at >= ${WARSAW_MIDNIGHT}) as camp,
            (select count(*)::int from campaign_recipients r
              where r.status = 'wyslany' and r.sent_at >= ${WARSAW_MIDNIGHT}) as total`,
    [id],
  );
  return {
    byStatus,
    byKind,
    sentTodayCampaign: today?.camp ?? 0,
    sentTodayTotal: today?.total ?? 0,
    dailyCap: dailyCap(),
  };
}

/** Wysyła test na adres admina (temat z [TEST]). Nic nie zapisuje w bazie. */
export async function sendTest(id: string, toEmail: string): Promise<void> {
  await loadUnsubSecret();
  const c = await getCampaign(id);
  if (!c) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
  const email = normalizeEmail(toEmail);
  if (!email) throw new WysylkiError('Nieprawidłowy adres testowy.');
  const contact = await one<{ id: string; name: string | null; company: string | null }>(
    `select id, name, company from contacts where email = $1`,
    [email],
  );
  const r = renderCampaign(c, {
    id: contact?.id ?? null,
    name: contact?.name ?? null,
    company: contact?.company ?? null,
    email,
  });
  const res = await sendBatch(
    [
      {
        from: marketingFrom(),
        replyTo: c.reply_to ?? defaultReplyTo(),
        to: email,
        subject: `[TEST] ${r.subject}`,
        html: r.html,
        text: r.text,
        headers: r.headers,
      },
    ],
    crypto.randomUUID(),
  );
  if (!res.ok) throw new WysylkiError(`Wysyłka testowa nie powiodła się: ${res.error}`, 502);
}

// ---------- Porcja ----------

interface RecipientRow {
  rid: string;
  email: string;
  contact_id: string | null;
  name: string | null;
  company: string | null;
  consent_marketing: boolean | null;
  unsubscribed_at: string | null;
  suppressed_reason: string | null;
  category: string | null;
}

const RECIPIENT_SELECT = `select r.id as rid, r.email, r.contact_id, c.name, c.company, c.consent_marketing,
       c.unsubscribed_at, c.suppressed_reason, c.category
  from campaign_recipients r left join contacts c on c.id = r.contact_id`;

type Verdict = { ok: true } | { ok: false; status: 'pominiety' | 'blad'; kind: ErrorKind; error: string };

/** Ponowne sprawdzenie warunku wysyłki tuż przed wysłaniem (kontakt mógł się wypisać). */
function verdict(r: RecipientRow): Verdict {
  if (!r.contact_id || !r.category) {
    return { ok: false, status: 'pominiety', kind: 'wycofana_zgoda', error: 'Kontakt usunięty z bazy.' };
  }
  if (!normalizeEmail(r.email)) return { ok: false, status: 'blad', kind: 'walidacja', error: 'Niepoprawny adres.' };
  const reason = marketabilityReason({
    consent_marketing: r.consent_marketing ?? false,
    unsubscribed_at: r.unsubscribed_at,
    suppressed_reason: r.suppressed_reason as SuppressedReason | null,
    category: r.category as ContactCategory,
  });
  if (!reason) return { ok: true };
  const kind: ErrorKind =
    reason === 'wypisany'
      ? 'wypis'
      : reason === 'zablokowany'
        ? r.suppressed_reason === 'skarga'
          ? 'skarga'
          : 'odbicie'
        : 'wycofana_zgoda';
  return { ok: false, status: 'pominiety', kind, error: SKIP_REASON_LABELS[reason] };
}

async function markRows(status: 'pominiety' | 'blad', items: { rid: string; kind: ErrorKind; error: string }[]) {
  if (!items.length) return;
  await q(
    `update campaign_recipients r set status = $1, error_kind = v.kind, error = v.err
       from (select unnest($2::uuid[]) as id, unnest($3::text[]) as kind, unnest($4::text[]) as err) v
      where r.id = v.id`,
    [status, items.map((i) => i.rid), items.map((i) => i.kind), items.map((i) => i.error)],
  );
}

/**
 * Tworzy partię z odbiorców, którzy nadal czekają. Warunek status = 'czeka' chroni przed tym,
 * że dwa procesy wezmą te same adresy. Zwraca tylko adresy zajęte przez ten proces (null, gdy żadnego).
 */
async function newBatch(campaignId: string, rows: RecipientRow[]): Promise<{ id: string; rows: RecipientRow[] } | null> {
  const b = await one<{ id: string }>(`insert into campaign_batches (campaign_id) values ($1) returning id`, [campaignId]);
  if (!b) throw new WysylkiError('Nie udało się utworzyć partii.', 500);
  const zajete = await q<{ rid: string }>(
    `update campaign_recipients set status = 'w_trakcie', batch_id = $2
      where id = any($1::uuid[]) and status = 'czeka' returning id as rid`,
    [rows.map((r) => r.rid), b.id],
  );
  const ids = new Set(zajete.map((z) => z.rid));
  const mine = rows.filter((r) => ids.has(r.rid));
  if (!mine.length) {
    await q(`delete from campaign_batches where id = $1`, [b.id]);
    return null;
  }
  return { id: b.id, rows: mine };
}

/** Przedłuża blokadę porcji o 3 minuty. Zwraca false, gdy blokada już nie jest nasza (wygasła i przejął ją inny proces). */
async function przedluzBlokade(lock: PorcjaLock): Promise<boolean> {
  const r = await q<{ token: string }>(
    `update campaigns set lock_until = now() + interval '3 minutes'
      where id = $1 and lock_until = $2::timestamptz returning lock_until::text as token`,
    [lock.id, lock.token],
  );
  if (!r.length) return false;
  lock.token = r[0].token;
  return true;
}

interface PorcjaLock {
  id: string;
  token: string;
}

async function failBatch(batchId: string, message: string): Promise<void> {
  await q(`update campaign_batches set status = 'blad', last_error = $2, updated_at = now() where id = $1`, [batchId, message]);
  await q(
    `update campaign_recipients set status = 'blad', error_kind = 'techniczny', error = $2
      where batch_id = $1 and status = 'w_trakcie'`,
    [batchId, message],
  );
}

/** Wysyła jedną partię. Zwraca liczby i czy wystąpił błąd sieci (partia zostaje „zlecona”). */
async function dispatch(
  c: CampaignRow,
  batchId: string,
  rows: RecipientRow[],
): Promise<{ sent: number; failed: number; network: boolean }> {
  const from = marketingFrom();
  const replyTo = c.reply_to ?? defaultReplyTo();
  let mails: OutMail[];
  try {
    mails = rows.map((r) => {
      const m = renderCampaign(c, { id: r.contact_id, name: r.name, company: r.company, email: r.email });
      return { from, replyTo, to: r.email, subject: m.subject, html: m.html, text: m.text, headers: m.headers };
    });
  } catch {
    // Np. brak UNSUB_SECRET. Partia zamyka się od razu, zamiast zostać „w trakcie” na zawsze.
    await failBatch(batchId, 'Nie udało się przygotować wiadomości (sprawdź konfigurację wypisów).');
    return { sent: 0, failed: rows.length, network: false };
  }

  let res: BatchResult;
  try {
    res = await sendBatch(mails, batchId);
  } catch {
    await q(
      `update campaign_batches set attempts = attempts + 1, last_error = 'Błąd połączenia z Resend.', updated_at = now() where id = $1`,
      [batchId],
    );
    return { sent: 0, failed: 0, network: true };
  }
  await q(`update campaign_batches set attempts = attempts + 1, updated_at = now() where id = $1`, [batchId]);

  if (res.ok && res.ids.length === rows.length) {
    await q(
      `update campaign_recipients r set status = 'wyslany', resend_id = v.rid, sent_at = now()
         from (select unnest($1::uuid[]) as id, unnest($2::text[]) as rid) v
        where r.id = v.id`,
      [rows.map((r) => r.rid), res.ids],
    );
    await q(`update campaign_batches set status = 'wyslana', last_error = null, updated_at = now() where id = $1`, [batchId]);
    return { sent: rows.length, failed: 0, network: false };
  }
  if (res.ok) {
    await failBatch(batchId, 'Resend zwrócił inną liczbę identyfikatorów. Sprawdź wysyłkę w panelu Resend.');
    return { sent: 0, failed: rows.length, network: false };
  }
  if (res.status === 409 && res.error.includes('invalid_idempotent_request')) {
    // Resend przyjął już partię z tym kluczem, a lista zmieniła się od tamtej pory (np. ktoś się wypisał).
    // Wiadomości wyszły za pierwszym razem, brakuje tylko ich identyfikatorów. Nie wysyłamy ponownie.
    await q(
      `update campaign_recipients set status = 'wyslany', sent_at = now() where batch_id = $1 and status = 'w_trakcie'`,
      [batchId],
    );
    await q(
      `update campaign_batches set status = 'wyslana', last_error = 'Przyjęta wcześniej, bez identyfikatorów.', updated_at = now() where id = $1`,
      [batchId],
    );
    return { sent: rows.length, failed: 0, network: false };
  }
  if (res.status === 409 || res.retryable) {
    await q(`update campaign_batches set last_error = $2, updated_at = now() where id = $1`, [batchId, res.error]);
    return { sent: 0, failed: 0, network: true };
  }
  await failBatch(batchId, res.error);
  return { sent: 0, failed: rows.length, network: false };
}

async function remainingToday(c: CampaignRow): Promise<number> {
  const row = await one<{ camp: number; total: number }>(
    `select (select count(*)::int from campaign_recipients r
              where r.campaign_id = $1 and r.status = 'wyslany' and r.sent_at >= ${WARSAW_MIDNIGHT}) as camp,
            (select count(*)::int from campaign_recipients r
              where r.status = 'wyslany' and r.sent_at >= ${WARSAW_MIDNIGHT}) as total`,
    [c.id],
  );
  return Math.max(0, Math.min(c.daily_limit - (row?.camp ?? 0), dailyCap() - (row?.total ?? 0)));
}

/** Hamulec: po 100 próbach (od ostatniego wznowienia) odbicia powyżej 5% zatrzymują kampanię. Zwraca powód albo null. */
async function checkStop(campaignId: string): Promise<PorcjaReason | null> {
  const st = await one<{ status: CampaignStatus }>(`select status from campaigns where id = $1`, [campaignId]);
  if (!st || (st.status !== 'potwierdzona' && st.status !== 'wysylana')) return 'zablokowana';
  const b = await one<{ sent: number; bounced: number }>(
    `select (count(*) filter (where r.status = 'wyslany'))::int as sent,
            (count(*) filter (where r.status = 'blad' and r.error_kind = 'odbicie'))::int as bounced
       from campaign_recipients r join campaigns k on k.id = r.campaign_id
      where r.campaign_id = $1 and (k.brake_since is null or r.sent_at >= k.brake_since)`,
    [campaignId],
  );
  const sent = b?.sent ?? 0;
  const bounced = b?.bounced ?? 0;
  const total = sent + bounced;
  if (total >= HAMULEC_MIN_SENT && bounced * 100 > total * HAMULEC_RATIO_PERCENT) {
    await q(`update campaigns set status = 'wstrzymana', stop_reason = $2, updated_at = now() where id = $1`, [
      campaignId,
      `Hamulec: odbicia ${bounced} z ${total} próbek (ponad ${HAMULEC_RATIO_PERCENT}%).`,
    ]);
    return 'hamulec';
  }
  return null;
}

async function runLocked(c: CampaignRow, max: number, category: ContactCategory | null, lock: PorcjaLock): Promise<PorcjaResult> {
  let sent = 0;
  let failed = 0;
  let network = false;
  let powod: PorcjaReason | undefined;

  const dailyLeft = await remainingToday(c);
  let budget = Math.min(max, dailyLeft);

  // 1. Najpierw partie zlecone wcześniej (ten sam Idempotency-Key, ta sama lista).
  const pending = await q<{ id: string }>(
    `select id from campaign_batches where campaign_id = $1 and status = 'zlecona' order by created_at`,
    [c.id],
  );
  for (const b of pending) {
    powod = (await checkStop(c.id)) ?? undefined;
    if (powod) break;
    const rows = await q<RecipientRow>(`${RECIPIENT_SELECT} where r.batch_id = $1 and r.status = 'w_trakcie' order by r.id`, [b.id]);
    const ok: RecipientRow[] = [];
    const bad: { rid: string; kind: ErrorKind; error: string }[] = [];
    for (const r of rows) {
      const v = verdict(r);
      if (v.ok) ok.push(r);
      else bad.push({ rid: r.rid, kind: v.kind, error: v.error });
    }
    await markRows('pominiety', bad);
    if (!ok.length) {
      await q(`update campaign_batches set status = 'wyslana', updated_at = now() where id = $1`, [b.id]);
      continue;
    }
    if (ok.length > budget) {
      powod = 'limit_dzienny';
      break;
    }
    budget -= ok.length;
    if (!(await przedluzBlokade(lock))) {
      powod = 'trwa';
      break;
    }
    const r = await dispatch(c, b.id, ok);
    sent += r.sent;
    failed += r.failed;
    if (r.network) {
      network = true;
      break;
    }
  }

  // 2. Nowe partie z odbiorców „czeka”, po ponownym sprawdzeniu warunku.
  let loops = 0;
  while (!network && !powod && budget > 0 && loops < PORCJA_LOOP_GUARD) {
    loops += 1;
    powod = (await checkStop(c.id)) ?? undefined;
    if (powod) break;
    const take = Math.min(BATCH_MAX, budget);
    // Klienci i urzędy idą w pierwszych partiach, reszta po nich.
    const rows = await q<RecipientRow>(
      `${RECIPIENT_SELECT} where r.campaign_id = $1 and r.status = 'czeka' and ($2::text is null or c.category = $2::text)
        order by (case when c.category in ('urzad','media') then 0 else 1 end), r.id limit ${take}`,
      [c.id, category],
    );
    if (!rows.length) break;

    const ok: RecipientRow[] = [];
    const skip: { rid: string; kind: ErrorKind; error: string }[] = [];
    const invalid: { rid: string; kind: ErrorKind; error: string }[] = [];
    for (const r of rows) {
      const v = verdict(r);
      if (v.ok) ok.push(r);
      else if (v.status === 'blad') invalid.push({ rid: r.rid, kind: v.kind, error: v.error });
      else skip.push({ rid: r.rid, kind: v.kind, error: v.error });
    }
    await markRows('pominiety', skip);
    await markRows('blad', invalid);
    if (!ok.length) continue;

    // Ta sama kolejność co przy ponowieniu partii (order by r.id): inaczej Resend odrzuci powtórzony Idempotency-Key.
    ok.sort((a, b) => (a.rid < b.rid ? -1 : a.rid > b.rid ? 1 : 0));
    const lote = await newBatch(c.id, ok);
    if (!lote) continue;
    budget -= lote.rows.length;
    if (!(await przedluzBlokade(lock))) {
      powod = 'trwa';
      break;
    }
    const r = await dispatch(c, lote.id, lote.rows);
    sent += r.sent;
    failed += r.failed;
    if (r.network) network = true;
  }

  if (sent > 0) {
    await q(`update campaigns set status = 'wysylana', updated_at = now() where id = $1 and status = 'potwierdzona'`, [c.id]);
  }
  const left = await one<{ n: number }>(
    `select count(*)::int as n from campaign_recipients where campaign_id = $1 and status in ('czeka', 'w_trakcie')`,
    [c.id],
  );
  const zostalo = left?.n ?? 0;
  if (zostalo === 0) {
    await q(
      `update campaigns set status = 'zakonczona', finished_at = now(), updated_at = now()
        where id = $1 and status in ('potwierdzona', 'wysylana')`,
      [c.id],
    );
  }
  if (!powod && network) powod = 'blad_sieci';
  if (!powod && zostalo > 0 && budget <= 0 && dailyLeft <= max) powod = 'limit_dzienny';

  const fresh = await one<{ status: CampaignStatus }>(`select status from campaigns where id = $1`, [c.id]);
  return { status: fresh?.status ?? c.status, wyslano: sent, bledy: failed, zostalo, powod };
}

/**
 * Jedna porcja (max 200 adresów = 2 partie po 100). Blokada na 3 minuty chroni przed równoległą wysyłką.
 * Ponawia zlecone partie tym samym Idempotency-Key. Sprawdza limity dzienne (Europe/Warsaw) i hamulec.
 */
export async function runPorcja(id: string, opts: { maxRecipients?: number; category?: ContactCategory } = {}): Promise<PorcjaResult> {
  await loadUnsubSecret(); // bez klucza linki wypisu nie działałyby, więc nie wysyłamy
  const max = intParam(opts.maxRecipients, 200, 1, 200);
  const c = await getCampaign(id);
  if (!c) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
  const blocked: PorcjaResult = { status: c.status, wyslano: 0, bledy: 0, zostalo: 0, powod: 'zablokowana' };
  if ((c.status !== 'potwierdzona' && c.status !== 'wysylana') || !c.content_hash) return blocked;
  if (hashCampaignContent(c) !== c.content_hash) return blocked;
  if (c.recipients_total === 0) return { ...blocked, powod: 'brak_adresow' };

  const zajeta = await q<{ token: string }>(
    `update campaigns set lock_until = now() + interval '3 minutes'
      where id = $1 and (lock_until is null or lock_until < now()) returning lock_until::text as token`,
    [id],
  );
  if (!zajeta.length) return { ...blocked, powod: 'trwa' };
  const lock: PorcjaLock = { id, token: zajeta[0].token };
  try {
    return await runLocked(c, max, opts.category ?? null, lock);
  } finally {
    // Zwalniamy tylko własną blokadę (ta sama wartość lock_until). Cudza, przejęta po wygaśnięciu, zostaje.
    await q(`update campaigns set lock_until = null where id = $1 and lock_until = $2::timestamptz`, [lock.id, lock.token]);
  }
}
