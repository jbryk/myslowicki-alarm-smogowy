// Wspólny kontrakt modułu kontaktów panelu MAS. Bez zapytań do bazy.
//
// Najważniejsze reguły:
// - Kontakt jest „marketowalny”, gdy nie jest wypisany ani zablokowany (odbicie, skarga),
//   a kategoria nie jest „prywatny” ani „do_usuniecia” (zob. isMarketable i REQUIRE_CONSENT).
// - Kategoria `category` ustawia człowiek (lub import dla „prywatny” i „do_usuniecia”); `category_auto` to tylko propozycja.
// - Kategorie zgodne z listą MAS w db/migrations/003_kontakty_wysylki.sql (check constraint).

export const CONTACT_CATEGORIES = [
  'nieprzypisany',
  'media',
  'urzad',
  'instytucja',
  'szkola',
  'rada_dzielnicy',
  'partner',
  'mieszkaniec',
  'prywatny',
  'do_usuniecia',
] as const;
export type ContactCategory = (typeof CONTACT_CATEGORIES)[number];

/** Etykiety PL. Kolejność kluczy = kolejność klawiszy 1–8 (zob. CATEGORY_KEY_ORDER). */
export const CATEGORY_LABELS: Record<ContactCategory, string> = {
  nieprzypisany: 'Nieprzypisany',
  media: 'Media',
  urzad: 'Urząd',
  instytucja: 'Instytucja',
  szkola: 'Szkoła',
  rada_dzielnicy: 'Rada dzielnicy',
  partner: 'Partner',
  mieszkaniec: 'Mieszkaniec',
  prywatny: 'Prywatny',
  do_usuniecia: 'Do usunięcia',
};

/** Kategorie przypisywane klawiszami 1–8 w kolejce weryfikacji (1 = media … 8 = prywatny). */
export const CATEGORY_KEY_ORDER = [
  'media',
  'urzad',
  'instytucja',
  'szkola',
  'rada_dzielnicy',
  'partner',
  'mieszkaniec',
  'prywatny',
] as const satisfies readonly ContactCategory[];

/** „Nieprzypisany” i „Do usunięcia” mają tylko przyciski. */
export const CATEGORY_BY_KEY: Record<string, ContactCategory> = Object.fromEntries(
  CATEGORY_KEY_ORDER.map((c, i) => [String(i + 1), c]),
);

/** Kategorie, których NIGDY nie wysyłamy (sprawdzane przy potwierdzeniu i przy każdej porcji). */
export const NEVER_MARKETED: readonly ContactCategory[] = ['prywatny', 'do_usuniecia'];

/**
 * Kategorie, do których piszemy TYLKO ze zgodą: osoby prywatne i kontakty, których nikt jeszcze nie sprawdził.
 * Media, urzędy, instytucje, szkoły, rady dzielnic i partnerzy dostają informacje na adresy służbowe.
 */
export const CONSENT_CATEGORIES: readonly ContactCategory[] = ['nieprzypisany', 'mieszkaniec'];

export const CONTACT_SOURCES = ['google', 'google_inne', 'crm', 'csv', 'vcard', 'formularz', 'reczne'] as const;
export type ContactSource = (typeof CONTACT_SOURCES)[number];

export const SOURCE_LABELS: Record<ContactSource, string> = {
  google: 'Google Contacts',
  google_inne: 'Google – inne kontakty',
  crm: 'CRM',
  csv: 'Plik CSV',
  vcard: 'vCard',
  formularz: 'Formularz kontaktowy',
  reczne: 'Ręcznie',
};

/** Źródła, które można wybrać przy imporcie (formularz i ręczne wpisy nie są importem). */
export const IMPORT_SOURCES = ['google', 'google_inne', 'crm', 'csv', 'vcard'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

export type SuppressedReason = 'odbicie' | 'skarga';

/** Wiersz kontaktu z bazy (kolumny tabeli `contacts`, daty jako tekst ISO). */
export interface Contact {
  id: string;
  created_at: string;
  updated_at: string;
  email: string;
  name: string | null;
  company: string | null;
  phone: string | null;
  position: string | null;
  city: string | null;
  notes: string | null;
  tags: string[];
  source: ContactSource;
  source_detail: string | null;
  category: ContactCategory;
  category_auto: ContactCategory | null;
  verified_at: string | null;
  verified_by: string | null;
  consent_marketing: boolean;
  consent_at: string | null;
  consent_source: string | null;
  unsubscribed_at: string | null;
  suppressed_reason: SuppressedReason | null;
  suppressed_at: string | null;
}

/** Jeden wiersz po parsowaniu importu (CSV, vCard, Google). Przed zapisem trafia przez normalizeEmail. */
export interface ImportRow {
  email: string;
  name: string | null;
  company: string | null;
  phone: string | null;
  position: string | null;
  city: string | null;
  /** Etykiety bez gwiazdek systemowych (Google: `* family` → `family`). */
  tags: string[];
}

/** Powód pominięcia kontaktu w wysyłce (do pokazania w podglądzie). */
export type SkipReason = 'brak_zgody' | 'wypisany' | 'zablokowany' | 'kategoria';

export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  brak_zgody: 'brak zgody',
  wypisany: 'wypisany',
  zablokowany: 'zablokowany (odbicie lub skarga)',
  kategoria: 'prywatny lub do usunięcia',
};

/**
 * Czy wysyłka wymaga zgody od WSZYSTKICH kategorii. Przy false zgody wymagają tylko CONSENT_CATEGORIES.
 * Wypis, blokada (odbicie, skarga) i kategorie z NEVER_MARKETED obowiązują zawsze.
 */
export const REQUIRE_CONSENT = false;

export type MarketabilityInput = Pick<Contact, 'consent_marketing' | 'unsubscribed_at' | 'suppressed_reason' | 'category'>;

/** Powód, dla którego kontakt NIE jest marketowalny, albo null, gdy można go wysłać. Kolejność ma znaczenie. */
export function marketabilityReason(c: MarketabilityInput): SkipReason | null {
  if (NEVER_MARKETED.includes(c.category)) return 'kategoria';
  if ((REQUIRE_CONSENT || CONSENT_CATEGORIES.includes(c.category)) && !c.consent_marketing) return 'brak_zgody';
  if (c.unsubscribed_at) return 'wypisany';
  if (c.suppressed_reason) return 'zablokowany';
  return null;
}

/** Czy do kontaktu można wysłać wiadomość (zob. marketabilityReason). */
export function isMarketable(c: MarketabilityInput): boolean {
  return marketabilityReason(c) === null;
}

export function isContactCategory(v: unknown): v is ContactCategory {
  return typeof v === 'string' && (CONTACT_CATEGORIES as readonly string[]).includes(v);
}

export function isContactSource(v: unknown): v is ContactSource {
  return typeof v === 'string' && (CONTACT_SOURCES as readonly string[]).includes(v);
}

export function isImportSource(v: unknown): v is ImportSource {
  return typeof v === 'string' && (IMPORT_SOURCES as readonly string[]).includes(v);
}
