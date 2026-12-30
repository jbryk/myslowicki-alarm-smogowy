// Dostęp do tabel `inquiries`, `form_limits` i `users` dla zapytań. Błędy (w tym brak tabeli) lecą wyżej.
import { one, q } from '../panel/db';
import type { InquiryRow, InquiryStatus } from './model';

export interface InquiryFilter {
  status?: InquiryStatus | null;
  /** UUID właściciela, „brak” (bez właściciela) albo null (wszyscy). */
  ownerId?: string | null;
  q?: string | null;
}

const COLUMNS = `i.id, i.created_at, i.updated_at, i.status, i.owner_id, i.name, i.company, i.email, i.phone,
  i.topic, i.message, i.source_page, i.consent_reply_at, i.mail_sent, i.mail_error, i.answered_at,
  i.internal_notes, i.contact_id, u.name as owner_name`;

const clampInt = (v: number, min: number, max: number, fallback: number) =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : fallback;

/** Warunki WHERE dla listy. Wartości idą przez parametry $n, nie przez sklejanie tekstu. */
function whereClause(f: InquiryFilter): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (f.status) {
    params.push(f.status);
    parts.push(`i.status = $${params.length}`);
  }
  if (f.ownerId === 'brak') {
    parts.push('i.owner_id is null');
  } else if (f.ownerId) {
    params.push(f.ownerId);
    parts.push(`i.owner_id = $${params.length}::uuid`);
  }
  const term = f.q?.trim().slice(0, 120);
  if (term) {
    params.push(`%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const n = params.length;
    parts.push(`(i.name ilike $${n} or i.email ilike $${n} or i.company ilike $${n} or i.topic ilike $${n} or i.message ilike $${n})`);
  }
  return { sql: parts.length ? `where ${parts.join(' and ')}` : '', params };
}

/** Lista zapytań, najnowsze pierwsze. */
export async function listInquiries(f: InquiryFilter & { limit: number; offset: number }): Promise<InquiryRow[]> {
  const w = whereClause(f);
  const limit = clampInt(f.limit, 1, 200, 50);
  const offset = clampInt(f.offset, 0, 1_000_000, 0);
  const params = [...w.params, limit, offset];
  return q<InquiryRow>(
    `select ${COLUMNS} from inquiries i left join users u on u.id = i.owner_id
      ${w.sql}
      order by i.created_at desc
      limit $${params.length - 1} offset $${params.length}`,
    params,
  );
}

export async function countInquiries(f: InquiryFilter): Promise<number> {
  const w = whereClause(f);
  const row = await one<{ n: number }>(`select count(*)::int as n from inquiries i ${w.sql}`, w.params);
  return row?.n ?? 0;
}

/** Liczba zapytań w każdym statusie (dla nagłówka listy). */
export async function countByStatus(): Promise<Partial<Record<InquiryStatus, number>>> {
  const rows = await q<{ status: InquiryStatus; n: number }>(
    `select status, count(*)::int as n from inquiries group by status`,
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

export async function getInquiry(id: string): Promise<InquiryRow | null> {
  return one<InquiryRow>(
    `select ${COLUMNS} from inquiries i left join users u on u.id = i.owner_id where i.id = $1`,
    [id],
  );
}

export interface NewInquiry {
  name: string;
  email: string;
  message: string;
  sourcePage: string;
  /** Skrót IP z solą (nigdy surowy adres). */
  ipHash: string | null;
}

/** Zapisuje zgłoszenie z formularza. Zwraca id. Zgoda na odpowiedź to zgłoszenie z formularza (czas zapisu). */
export async function createInquiry(d: NewInquiry): Promise<string> {
  const row = await one<{ id: string }>(
    `insert into inquiries (name, email, message, source_page, consent_reply_at, ip_hash)
     values ($1, $2, $3, $4, now(), $5)
     returning id`,
    [d.name, d.email, d.message, d.sourcePage, d.ipHash],
  );
  if (!row) throw new Error('Nie zapisano zapytania.');
  return row.id;
}

/** Wynik wysyłki powiadomienia do biura (zapisywany po wysłaniu). */
export async function setInquiryMail(id: string, sent: boolean, error: string | null): Promise<void> {
  await q(`update inquiries set mail_sent = $2, mail_error = $3, updated_at = now() where id = $1`, [id, sent, error]);
}

export interface InquiryPatch {
  status?: InquiryStatus;
  ownerId?: string | null;
  internalNotes?: string | null;
}

/** Zmiana statusu, właściciela albo notatek. Zwraca false, gdy zapytania nie ma. */
export async function updateInquiry(id: string, p: InquiryPatch): Promise<boolean> {
  const sets: string[] = [];
  const params: unknown[] = [id];
  if (p.status !== undefined) {
    params.push(p.status);
    sets.push(`status = $${params.length}`);
    if (p.status === 'odpowiedziano') sets.push('answered_at = coalesce(answered_at, now())');
  }
  if (p.ownerId !== undefined) {
    params.push(p.ownerId);
    sets.push(`owner_id = $${params.length}::uuid`);
  }
  if (p.internalNotes !== undefined) {
    params.push(p.internalNotes);
    sets.push(`internal_notes = $${params.length}`);
  }
  if (!sets.length) return (await one<{ id: string }>(`select id from inquiries where id = $1`, [id])) !== null;
  sets.push('updated_at = now()');
  const rows = await q<{ id: string }>(`update inquiries set ${sets.join(', ')} where id = $1 returning id`, params);
  return rows.length > 0;
}

/** Trwałe usunięcie (tylko administrator, w API). Zwraca false, gdy nie ma zapytania. */
export async function deleteInquiry(id: string): Promise<boolean> {
  const rows = await q<{ id: string }>(`delete from inquiries where id = $1 returning id`, [id]);
  return rows.length > 0;
}

/** Aktywni członkowie zespołu (do wyboru właściciela). */
export async function listActiveUsers(): Promise<{ id: string; name: string; email: string }[]> {
  return q<{ id: string; name: string; email: string }>(`select id, name, email from users where active order by name, email`);
}

/**
 * Limit zgłoszeń: max 5 na godzinę na IP i max 3 na godzinę na e-mail.
 * Przy przekroczeniu zwraca false. Gdy zwraca true, zapisuje wpis (bez surowego IP ani e-maila).
 */
export async function checkFormLimit(ipHash: string, emailHash: string): Promise<boolean> {
  const counts = await one<{ ip: number; mail: number }>(
    `select count(*) filter (where kind = 'ip')::int as ip,
            count(*) filter (where kind = 'email')::int as mail
       from form_limits
      where created_at > now() - interval '1 hour'
        and ((kind = 'ip' and key = $1) or (kind = 'email' and key = $2))`,
    [ipHash, emailHash],
  );
  if ((counts?.ip ?? 0) >= 5) return false;
  if ((counts?.mail ?? 0) >= 3) return false;
  await q(`insert into form_limits (kind, key) values ('ip', $1), ('email', $2)`, [ipHash, emailHash]);
  return true;
}
