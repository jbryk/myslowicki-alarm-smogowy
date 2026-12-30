// Zapytania z formularza kontaktowego: statusy, walidacja i parsowanie zapytań z URL (bez bazy).
import { clampText, normalizeEmail } from '../wspolne/normalize';

export const INQUIRY_STATUSES = ['nowe', 'w_toku', 'odpowiedziano', 'zamkniete', 'spam'] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];

export const INQUIRY_STATUS_LABELS: Record<InquiryStatus, string> = {
  nowe: 'Nowe',
  w_toku: 'W toku',
  odpowiedziano: 'Odpowiedziano',
  zamkniete: 'Zamknięte',
  spam: 'Spam',
};

export function isInquiryStatus(v: unknown): v is InquiryStatus {
  return typeof v === 'string' && (INQUIRY_STATUSES as readonly string[]).includes(v);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Limity pól formularza (zgodne z atrybutami maxlength na stronie /kontakt/). */
export const LIMIT_IMIE = 100;
export const LIMIT_TRESC = 5000;
export const LIMIT_NOTATKI = 5000;
const MSG_MISSING = 'Sprawdź, czy imię, adres e-mail i wiadomość są wpisane poprawnie.';

/** Wiersz tabeli `inquiries` (bez załączników, których formularz nie przyjmuje). */
export interface Inquiry {
  id: string;
  created_at: string;
  updated_at: string;
  status: InquiryStatus;
  owner_id: string | null;
  name: string;
  company: string | null;
  email: string;
  phone: string | null;
  topic: string | null;
  message: string;
  source_page: string | null;
  consent_reply_at: string;
  mail_sent: boolean;
  mail_error: string | null;
  answered_at: string | null;
  internal_notes: string | null;
  contact_id: string | null;
}

/** Wiersz z dołączoną nazwą właściciela (z users). */
export interface InquiryRow extends Inquiry {
  owner_name: string | null;
}

export interface InquiryInput {
  name: string;
  email: string;
  message: string;
}

export type ValidationResult = { ok: true; value: InquiryInput } | { ok: false; errors: string[] };

/** Walidacja zgłoszenia z formularza. Komunikat zgodny z dotychczasowym formularzem. */
export function validateInquiry(input: Record<string, unknown>): ValidationResult {
  const name = clampText(input.imie, LIMIT_IMIE)?.replace(/[\r\n]+/g, ' ') ?? null;
  const email = normalizeEmail(input.email);
  const message = clampText(input.tresc, LIMIT_TRESC);
  if (!name || !email || !message) return { ok: false, errors: [MSG_MISSING] };
  return { ok: true, value: { name, email, message } };
}

export interface InquiryQuery {
  status: InquiryStatus | null;
  /** UUID członka zespołu, „brak” (bez właściciela) albo null (wszyscy). */
  ownerId: string | null;
  q: string | null;
  limit: number;
  offset: number;
}

/** Parametry listy z URL (lub z API). Nieznane wartości są ignorowane. */
export function parseInquiryQuery(sp: URLSearchParams): InquiryQuery {
  const st = sp.get('status');
  const owner = sp.get('owner') ?? '';
  const ownerId = owner === 'brak' ? 'brak' : UUID_RE.test(owner) ? owner : null;
  const limitRaw = Number(sp.get('limit'));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.floor(limitRaw)) : 50;
  const offsetRaw = Number(sp.get('offset'));
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
  const q = (sp.get('q') ?? '').trim().slice(0, 120);
  return { status: isInquiryStatus(st) ? st : null, ownerId, q: q || null, limit, offset };
}
