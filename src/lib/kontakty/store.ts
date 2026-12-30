// Baza kontaktów: odczyt z filtrami, zmiany ręczne (z adresem e-mail), kategorie, usuwanie, listy, import i upsert z formularza.
// Zapytania przez q()/one() z src/lib/panel/db.ts. Zmiany zbiorcze to jedno zapytanie z = any($1::uuid[]).

import { one, q, withTx } from '../panel/db';
import { clampText, normalizeEmail } from '../wspolne/normalize';
import { importCategory, isOwnDomain, proposeCategory } from './categorize';
import {
  CONTACT_CATEGORIES,
  isContactCategory,
  isContactSource,
  type Contact,
  type ContactCategory,
  type ContactSource,
  type ImportRow,
  type ImportSource,
} from './model';
import { normalizeTags } from './parse';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Maksymalna liczba kontaktów w jednej operacji zbiorczej (zaznaczenie albo filtr). */
export const MAX_BULK = 5000;

const COLS = 'id, created_at, updated_at, email, name, company, phone, position, city, notes, tags, source, source_detail, category, category_auto, verified_at, verified_by, consent_marketing, consent_at, consent_source, unsubscribed_at, suppressed_reason, suppressed_at';
const COLS_C = COLS.split(',').map((c) => `c.${c.trim()}`).join(', ');

// ---------- Filtr ----------

export interface ContactFilter {
  categories?: ContactCategory[];
  source?: ContactSource;
  /** Dokładna etykieta (tag). */
  tag?: string;
  listId?: string;
  /** Szukaj w e-mailu, nazwie i firmie. */
  q?: string;
  /** Dokładna domena, np. „firma.pl”. */
  domain?: string;
  /** Propozycja z reguł (category_auto). */
  proposal?: ContactCategory;
  verified?: 'tak' | 'nie';
}

/** Sprawdza i oczyszcza filtr z URL albo z JSON. Nieznane wartości są pomijane. */
export function parseContactFilter(raw: unknown): ContactFilter {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const f: ContactFilter = {};
  if (Array.isArray(o.categories)) {
    const cats = [...new Set(o.categories.filter(isContactCategory))];
    if (cats.length) f.categories = cats;
  }
  if (isContactSource(o.source)) f.source = o.source;
  const tag = clampText(o.tag, 60);
  if (tag) f.tag = tag;
  if (typeof o.listId === 'string' && UUID_RE.test(o.listId)) f.listId = o.listId;
  const search = clampText(o.q, 200);
  if (search) f.q = search;
  const domain = clampText(o.domain, 200);
  if (domain) f.domain = domain.toLowerCase().replace(/^@/, '');
  if (isContactCategory(o.proposal)) f.proposal = o.proposal;
  if (o.verified === 'tak' || o.verified === 'nie') f.verified = o.verified;
  return f;
}

/** Filtr z parametrów adresu (nazwy po polsku, kategorie jako wiele wartości). */
export function filterFromSearchParams(sp: URLSearchParams): ContactFilter {
  return parseContactFilter({
    categories: sp.getAll('kategoria'),
    source: sp.get('zrodlo'),
    tag: sp.get('etykieta'),
    listId: sp.get('lista'),
    q: sp.get('szukaj'),
    domain: sp.get('domena'),
    proposal: sp.get('propozycja'),
    verified: sp.get('weryfikacja'),
  });
}

const escLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/**
 * Warunki filtra dla tabeli `contacts` z aliasem `c`.
 * Użycie: `select ... from contacts c ${where}`. Parametry są numerowane od $1, `where` jest pusty bez warunków.
 */
export function buildContactFilter(filter: ContactFilter = {}): { where: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  const add = (sql: (p: string) => string, value: unknown) => {
    params.push(value);
    parts.push(sql(`$${params.length}`));
  };
  if (filter.categories?.length) add((p) => `c.category = any(${p}::text[])`, filter.categories);
  if (filter.source) add((p) => `c.source = ${p}`, filter.source);
  if (filter.tag) add((p) => `${p} = any(c.tags)`, filter.tag);
  if (filter.listId)
    add(
      (p) => `exists (select 1 from contact_list_members m where m.list_id = ${p}::uuid and m.contact_id = c.id)`,
      filter.listId,
    );
  if (filter.q) add((p) => `(c.email ilike ${p} or c.name ilike ${p} or c.company ilike ${p})`, `%${escLike(filter.q)}%`);
  if (filter.domain) add((p) => `split_part(c.email, '@', 2) = ${p}`, filter.domain);
  if (filter.proposal) add((p) => `c.category_auto = ${p}`, filter.proposal);
  if (filter.verified === 'tak') parts.push('c.verified_at is not null');
  if (filter.verified === 'nie') parts.push('c.verified_at is null');
  return { where: parts.length ? `where ${parts.join(' and ')}` : '', params };
}

// ---------- Odczyt ----------

/** Kolumny sortowania listy kontaktów (klucz z adresu → wyrażenie SQL). Tylko z tej listy, nic z żądania nie trafia do SQL. */
export const CONTACT_SORTS = {
  nazwa: "lower(coalesce(nullif(c.name, ''), c.email))",
  email: 'c.email',
  firma: "lower(nullif(c.company, ''))",
  kategoria: 'c.category',
  zrodlo: 'c.source',
  etykiety: 'lower(c.tags[1])',
  miasto: "lower(nullif(c.city, ''))",
  propozycja: 'c.category_auto',
  domena: "split_part(c.email, '@', 2)",
  dodano: 'c.created_at',
} as const;
export type ContactSort = keyof typeof CONTACT_SORTS;
export const isContactSort = (v: unknown): v is ContactSort => typeof v === 'string' && Object.prototype.hasOwnProperty.call(CONTACT_SORTS, v);

/** Liczba kontaktów w każdej kategorii (do szybkich filtrów). */
export async function countByCategory(): Promise<Record<string, number>> {
  const rows = await q<{ category: string; n: number }>(`select category, count(*)::int as n from contacts group by category`);
  return Object.fromEntries(rows.map((r) => [r.category, r.n]));
}

/** Liczba kontaktów z każdą etykietą (do podpowiedzi w filtrze), najczęstsze najpierw. */
export async function listTagCounts(limit = 300): Promise<{ tag: string; n: number }[]> {
  return q<{ tag: string; n: number }>(
    `select t as tag, count(*)::int as n from contacts, unnest(tags) as t
      group by t order by n desc, t limit ${Math.min(Math.max(Math.floor(limit), 1), 1000)}`,
  );
}

export async function listKontakty(
  filter: ContactFilter,
  opts: { limit?: number; offset?: number; order?: 'nowe' | 'domena'; sort?: ContactSort; desc?: boolean } = {},
): Promise<{ rows: Contact[]; total: number }> {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), 200);
  const offset = Math.max(Math.floor(opts.offset ?? 0), 0);
  const { where, params } = buildContactFilter(filter);
  const order = opts.sort
    ? `${CONTACT_SORTS[opts.sort]} ${opts.desc ? 'desc' : 'asc'} nulls last, c.email, c.id`
    : opts.order === 'domena'
      ? "split_part(c.email, '@', 2), c.email"
      : 'c.created_at desc, c.id';
  const total = await one<{ n: number }>(`select count(*)::int as n from contacts c ${where}`, params);
  const rows = await q<Contact>(
    `select ${COLS_C} from contacts c ${where} order by ${order} limit ${limit} offset ${offset}`,
    params,
  );
  return { rows, total: total?.n ?? 0 };
}

export async function getKontakt(id: string): Promise<Contact | null> {
  return one<Contact>(`select ${COLS_C} from contacts c where c.id = $1`, [id]);
}

/** Zawartość rejestru zgód dla adresu (najnowsze zdarzenia). */
export async function consentHistory(email: string, limit = 50) {
  return q<{ at: string; event: string; source: string | null; detail: string | null; actor: string | null }>(
    `select l.at, l.event, l.source, l.detail, u.name as actor
       from consent_log l left join users u on u.id = l.actor_id
      where l.email = $1 order by l.at desc limit ${Math.min(Math.max(limit, 1), 200)}`,
    [email],
  );
}

/** Zamienia zaznaczenie albo filtr z żądania na listę id. Odmawia pustego filtra i zbyt dużych zbiorów. */
export async function resolveTargets(raw: { ids?: unknown; filter?: unknown }): Promise<{ ids: string[] } | { error: string }> {
  if (Array.isArray(raw.ids)) {
    const ids = [...new Set(raw.ids.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)))];
    if (!ids.length) return { error: 'Nie zaznaczono żadnego kontaktu.' };
    if (ids.length > MAX_BULK) return { error: `Zaznaczono za dużo kontaktów naraz (maks. ${MAX_BULK}).` };
    return { ids };
  }
  const filter = parseContactFilter(raw.filter);
  const { where, params } = buildContactFilter(filter);
  if (!where) return { error: 'Pusty filtr. Zaznacz kontakty albo ustaw filtr.' };
  const rows = await q<{ id: string }>(`select c.id from contacts c ${where} limit ${MAX_BULK + 1}`, params);
  if (rows.length > MAX_BULK) return { error: `Filtr obejmuje ponad ${MAX_BULK} kontaktów. Zawęź filtr.` };
  return { ids: rows.map((r) => r.id) };
}

// ---------- Zmiany ręczne ----------

export interface ContactPatch {
  /** Nowy adres (małe litery). Odrzucany dla wypisanych i zablokowanych oraz gdy adres już jest w bazie. */
  email?: string;
  name?: string | null;
  company?: string | null;
  phone?: string | null;
  position?: string | null;
  city?: string | null;
  notes?: string | null;
  tags?: string[];
}

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;

/** Błąd edycji z komunikatem dla użytkownika (status HTTP w `status`). */
export class ContactEditError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface NewContact extends ContactPatch {
  category?: unknown;
  /** Skąd jest zgoda na wiadomości. Puste = bez zgody. */
  consentSource?: unknown;
}

/**
 * Ręczne dodanie jednego kontaktu. Kategorię wybiera człowiek, więc od razu jest zatwierdzona
 * (poza „nieprzypisany”, który zostaje do weryfikacji). Istniejącego adresu nie zmienia: zwraca jego id w `existingId`.
 */
export async function createKontakt(
  data: NewContact,
  actorId: string,
): Promise<{ contact: Contact } | { existingId: string }> {
  const email = normalizeEmail(data.email);
  if (!email) throw new ContactEditError('Podaj prawidłowy adres e-mail.');
  if (!isContactCategory(data.category)) throw new ContactEditError('Wybierz kategorię.');
  const consentSource = clampText(data.consentSource, 200);
  const company = clampText(data.company, 200);
  const tags = normalizeTags(data.tags);
  // Usunięty kontakt zostawia ślad tylko w rejestrze zgód. Kto się wypisał, wraca wyłącznie z nową zgodą.
  if (!consentSource) {
    const left = await one<{ event: string }>(
      `select event from consent_log l where lower(l.email) = $1 and event in ('wypis', 'skarga')
          and not exists (select 1 from contacts c where c.email = $1) limit 1`,
      [email],
    );
    if (left) throw new ContactEditError('Ta osoba wcześniej się wypisała z wiadomości. Może ją dodać administrator, wpisując nową zgodę.', 409);
  }
  // Kontakt, zgoda i wpis w rejestrze zgód w jednym zapytaniu, żeby nie powstała zgoda bez śladu.
  const contact = await one<Contact>(
    `with n as (
       insert into contacts (email, name, company, phone, position, city, notes, tags, source, category, category_auto,
                             verified_at, verified_by, consent_marketing, consent_at, consent_source)
       values ($1, $2, $3, $4, $5, $6, $7, $8::text[], 'reczne', $9::text, $10,
               case when $9::text = 'nieprzypisany' then null else now() end,
               case when $9::text = 'nieprzypisany' then null else $11::uuid end,
               $12::text is not null, case when $12::text is not null then now() end, $12::text)
       on conflict (email) do nothing
       returning ${COLS}
     ), l as (
       insert into consent_log (email, contact_id, event, source, actor_id, detail)
       select email, id, 'reczne_wlaczenie', $12::text, $11::uuid, 'ręczne dodanie kontaktu' from n where consent_marketing
     )
     select * from n`,
    [
      email,
      clampText(data.name, 200),
      company,
      clampText(data.phone, 40),
      clampText(data.position, 200),
      clampText(data.city, 120),
      clampText(data.notes, 5000),
      tags,
      data.category,
      proposeCategory({ email, company, labels: tags }),
      actorId,
      consentSource,
    ],
  );
  if (contact) return { contact };
  const existing = await one<{ id: string }>(`select id from contacts where email = $1`, [email]);
  if (!existing) throw new ContactEditError('Nie udało się dodać kontaktu. Spróbuj ponownie.', 409);
  return { existingId: existing.id };
}

/** Edycja danych kontaktu, także adresu e-mail (kategorie mają osobną funkcję). */
export async function updateKontakt(id: string, patch: ContactPatch): Promise<Contact | null> {
  const sets: string[] = [];
  const params: unknown[] = [id];
  const set = (col: string, val: unknown) => {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.email !== undefined) {
    const email = String(patch.email).trim().toLowerCase();
    if (email.length > 254 || !EMAIL_RE.test(email)) throw new ContactEditError('Nieprawidłowy adres e-mail.');
    const cur = await one<{ email: string; blocked: boolean }>(
      `select email, (unsubscribed_at is not null or suppressed_reason is not null) as blocked from contacts where id = $1`,
      [id],
    );
    if (!cur) return null;
    if (cur.email !== email) {
      if (cur.blocked) throw new ContactEditError('Adres jest wypisany albo zablokowany, nie zmieniamy go.');
      const taken = await one<{ id: string }>(`select id from contacts where email = $1 and id <> $2`, [email, id]);
      if (taken) throw new ContactEditError('Ten adres jest już w bazie.', 409);
      set('email', email);
    }
  }
  const text: [keyof ContactPatch, string, number][] = [
    ['name', 'name', 200],
    ['company', 'company', 200],
    ['phone', 'phone', 40],
    ['position', 'position', 200],
    ['city', 'city', 120],
    ['notes', 'notes', 5000],
  ];
  for (const [key, col, max] of text) {
    if (key in patch) set(col, clampText(patch[key], max));
  }
  if (patch.tags) set('tags', normalizeTags(patch.tags));
  if (!sets.length) return getKontakt(id);
  return one<Contact>(
    `update contacts set ${sets.join(', ')}, updated_at = now() where id = $1 returning ${COLS}`,
    params,
  );
}

/**
 * Ustawia kategorię (człowiek ją zatwierdza, więc zapisujemy verified_at i verified_by).
 * Tryb „accept”: kontakt „nieprzypisany” dostaje propozycję z reguł, a pozostałe zachowują swoją kategorię.
 */
export async function setCategory(
  ids: string[],
  mode: { category: ContactCategory } | { accept: true },
  actorId: string,
): Promise<number> {
  if ('accept' in mode) {
    const rows = await q<{ id: string }>(
      `update contacts set
         category = case when category = 'nieprzypisany' then coalesce(category_auto, category) else category end,
         verified_at = now(), verified_by = $2::uuid, updated_at = now()
       where id = any($1::uuid[]) returning id`,
      [ids, actorId],
    );
    return rows.length;
  }
  const rows = await q<{ id: string }>(
    `update contacts set category = $2, verified_at = now(), verified_by = $3::uuid, updated_at = now()
      where id = any($1::uuid[]) returning id`,
    [ids, mode.category, actorId],
  );
  return rows.length;
}

/**
 * Trwałe usunięcie jednego kontaktu z listy. Wypisanych i zablokowanych nie usuwamy,
 * bo razem z kontaktem zniknęłaby blokada i ponowny import dodałby adres jako nowy.
 */
export async function deleteContact(id: string): Promise<'ok' | 'brak' | 'zablokowany'> {
  const row = await one<{ blocked: boolean }>(
    `select (unsubscribed_at is not null or suppressed_reason is not null) as blocked from contacts where id = $1`,
    [id],
  );
  if (!row) return 'brak';
  if (row.blocked) return 'zablokowany';
  await q(`delete from contacts where id = $1`, [id]);
  return 'ok';
}

/** Trwałe usunięcie: tylko kontakty w kategorii „do_usuniecia”. Zwraca liczbę usuniętych. */
export async function deleteContactsPermanently(ids: string[]): Promise<number> {
  const rows = await q<{ id: string }>(
    `delete from contacts where id = any($1::uuid[]) and category = 'do_usuniecia' returning id`,
    [ids],
  );
  return rows.length;
}

/** Trwałe usunięcie zaznaczonych bez względu na kategorię. Wypisani i zablokowani zostają (zob. deleteContact). */
export async function deleteSelected(ids: string[]): Promise<number> {
  const rows = await q<{ id: string }>(
    `delete from contacts where id = any($1::uuid[]) and unsubscribed_at is null and suppressed_reason is null returning id`,
    [ids],
  );
  return rows.length;
}

/** Dodaje i usuwa etykiety w wielu kontaktach. Zwraca liczbę kontaktów, w których coś się zmieniło. */
export async function changeTags(ids: string[], add: string[], remove: string[]): Promise<number> {
  const rows = await q<{ id: string }>(
    `update contacts c set tags = n.tags, updated_at = now()
       from (select k.id, array(
               select t from (
                 select t, min(o) as o from unnest(k.tags || $2::text[]) with ordinality as u(t, o)
                  where not (t = any($3::text[])) group by t
               ) d order by o) as tags
               from contacts k where k.id = any($1::uuid[])) n
      where c.id = n.id and c.tags is distinct from n.tags returning c.id`,
    [ids, add, remove],
  );
  return rows.length;
}

/** Kontakty do eksportu (bez limitu strony). */
export async function exportContacts(target: { ids: string[] } | { filter: ContactFilter }): Promise<Contact[]> {
  if ('ids' in target) {
    return q<Contact>(`select ${COLS_C} from contacts c where c.id = any($1::uuid[]) order by c.category, c.email`, [target.ids]);
  }
  const { where, params } = buildContactFilter(target.filter);
  return q<Contact>(`select ${COLS_C} from contacts c ${where} order by c.category, c.email`, params);
}

export type ConsentAction = 'zgoda' | 'cofnij_zgode' | 'wypisz' | 'odblokuj';

/**
 * Ręczna zmiana zgody i blokady. Każda zmiana ma wpis w rejestrze zgód.
 * Wypisu i skargi nie da się cofnąć: to decyzja odbiorcy. Odblokować można tylko adres po odbiciu.
 */
export async function changeConsent(id: string, action: ConsentAction, source: string | null, actorId: string): Promise<void> {
  await withTx(async (tx) => {
    const c = (await tx.query(
      `select email, consent_marketing, unsubscribed_at, suppressed_reason from contacts where id = $1 for update`,
      [id],
    )).rows[0] as Pick<Contact, 'email' | 'consent_marketing' | 'unsubscribed_at' | 'suppressed_reason'> | undefined;
    if (!c) throw new ContactEditError('Nie znaleziono kontaktu.', 404);
    const log = (event: string, src: string, detail: string) =>
      tx.query(
        `insert into consent_log (email, contact_id, event, source, actor_id, detail) values ($1, $2, $3, $4, $5, $6)`,
        [c.email, id, event, src, actorId, detail],
      );
    if (action === 'zgoda') {
      if (!source) throw new ContactEditError('Wpisz, skąd jest zgoda.');
      if (c.unsubscribed_at || c.suppressed_reason) throw new ContactEditError('Adres jest wypisany albo zablokowany. Zgody nie można wpisać.', 409);
      await tx.query(
        `update contacts set consent_marketing = true, consent_at = now(), consent_source = $2, updated_at = now() where id = $1`,
        [id, source],
      );
      await log('reczne_wlaczenie', source, 'zgoda wpisana w panelu');
    } else if (action === 'cofnij_zgode') {
      if (!c.consent_marketing) throw new ContactEditError('Ten kontakt nie ma zgody.', 409);
      await tx.query(`update contacts set consent_marketing = false, updated_at = now() where id = $1`, [id]);
      await log('reczne_wylaczenie', 'panel', 'zgoda cofnięta w panelu');
    } else if (action === 'wypisz') {
      if (c.unsubscribed_at) throw new ContactEditError('Ten adres jest już wypisany.', 409);
      await tx.query(
        `update contacts set unsubscribed_at = now(), consent_marketing = false, updated_at = now() where id = $1`,
        [id],
      );
      await log('wypis', 'panel', 'wypisany ręcznie, na prośbę odbiorcy');
    } else {
      if (c.unsubscribed_at || c.suppressed_reason !== 'odbicie') {
        throw new ContactEditError('Odblokować można tylko adres zablokowany po odbiciu.', 409);
      }
      await tx.query(`update contacts set suppressed_reason = null, suppressed_at = null, updated_at = now() where id = $1`, [id]);
      await log('reczne_wlaczenie', 'panel', 'odblokowany po odbiciu');
    }
  });
}

// ---------- Listy ----------

export interface ContactListRow {
  id: string;
  name: string;
  created_at: string;
  members: number;
}

export async function listLists(): Promise<ContactListRow[]> {
  return q<ContactListRow>(
    `select l.id, l.name, l.created_at, count(m.contact_id)::int as members
       from contact_lists l left join contact_list_members m on m.list_id = l.id
      group by l.id order by l.name`,
  );
}

export async function createList(name: string, actorId: string): Promise<string> {
  const row = await one<{ id: string }>(
    `insert into contact_lists (name, created_by) values ($1, $2::uuid) returning id`,
    [name, actorId],
  );
  return row!.id;
}

export async function renameList(id: string, name: string): Promise<void> {
  await q(`update contact_lists set name = $2 where id = $1::uuid`, [id, name]);
}

export async function deleteList(id: string): Promise<void> {
  await q(`delete from contact_lists where id = $1::uuid`, [id]);
}

/** Dodaje kontakty do listy (duplikaty są pomijane). Zwraca liczbę dodanych. */
export async function addToList(listId: string, ids: string[]): Promise<number> {
  const rows = await q<{ contact_id: string }>(
    `insert into contact_list_members (list_id, contact_id)
     select $1::uuid, x from unnest($2::uuid[]) as x
     on conflict do nothing returning contact_id`,
    [listId, ids],
  );
  return rows.length;
}

export async function removeFromList(listId: string, ids: string[]): Promise<number> {
  const rows = await q<{ contact_id: string }>(
    `delete from contact_list_members where list_id = $1::uuid and contact_id = any($2::uuid[]) returning contact_id`,
    [listId, ids],
  );
  return rows.length;
}

// ---------- Formularz kontaktowy ----------


// ---------- Import ----------

export interface ImportMeta {
  fileName?: string | null;
  source: ImportSource;
  declaredConsent: boolean;
  consentSource?: string | null;
  /** Rekordy odrzucone przez parser (brak albo zły e-mail). */
  invalid: number;
  /** Liczba rekordów w pliku (poprawne + odrzucone). */
  records: number;
}

export type ImportRowStatus = 'nowy' | 'aktualizacja' | 'wypisany_lub_zablokowany';

export interface ImportResult {
  committed: boolean;
  importId: string | null;
  rows_total: number;
  rows_invalid: number;
  /** Unikalne adresy po scaleniu duplikatów. */
  rows_unique: number;
  rows_new: number;
  rows_updated: number;
  /** Adresy wypisane lub zablokowane (dane uzupełniane, zgody nie zmieniane). */
  rows_suppressed: number;
  /** Zgody włączone przez deklarację w imporcie. */
  rows_consent: number;
  /** Propozycje kategorii z reguł (dla unikalnych adresów). */
  by_category: Record<ContactCategory, number>;
  /** Ile adresów trafi od razu do „prywatny” (bezpiecznik). */
  auto_private: number;
  sample: { email: string; name: string | null; company: string | null; tags: string[]; category_auto: ContactCategory; status: ImportRowStatus }[];
}

const CHUNK = 500;

interface PreparedRow extends ImportRow {
  auto: ContactCategory;
  category: ContactCategory;
}

/** Scala duplikaty adresu w jednym pliku (pierwsza niepusta wartość wygrywa, etykiety się sumują). */
function mergeRows(rows: ImportRow[]): ImportRow[] {
  const map = new Map<string, ImportRow>();
  for (const r of rows) {
    const cur = map.get(r.email);
    if (!cur) {
      map.set(r.email, { ...r, tags: [...r.tags] });
      continue;
    }
    cur.name ??= r.name;
    cur.company ??= r.company;
    cur.phone ??= r.phone;
    cur.position ??= r.position;
    cur.city ??= r.city;
    cur.tags = normalizeTags([...cur.tags, ...r.tags]);
  }
  return [...map.values()];
}

function emptyCounts(): Record<ContactCategory, number> {
  return Object.fromEntries(CONTACT_CATEGORIES.map((c) => [c, 0])) as Record<ContactCategory, number>;
}

/**
 * Import kontaktów. `commit: false` = tylko podgląd z tymi samymi liczbami (bez zapisu).
 * Zasady: nie odwija wypisu ani blokady, nie nadpisuje wypełnionych pól, nie obniża zweryfikowanej kategorii,
 * zgodę włącza tylko deklaracja w imporcie (z wpisem w consent_log).
 */
export async function importContacts(
  rawRows: ImportRow[],
  meta: ImportMeta,
  actorId: string,
  opts: { commit: boolean },
): Promise<ImportResult> {
  const merged = mergeRows(rawRows);
  const prepared: PreparedRow[] = merged.map((r) => {
    const tags = isOwnDomain(r.email) ? normalizeTags([...r.tags, 'zespol']) : r.tags;
    const auto = proposeCategory({ email: r.email, company: r.company, labels: tags });
    return { ...r, tags, auto, category: importCategory(auto) };
  });

  const existing = new Map<string, { blocked: boolean; consent: boolean }>();
  for (let i = 0; i < prepared.length; i += 1000) {
    const emails = prepared.slice(i, i + 1000).map((r) => r.email);
    const rows = await q<{ email: string; blocked: boolean; consent: boolean }>(
      `select email, (unsubscribed_at is not null or suppressed_reason is not null) as blocked, consent_marketing as consent
         from contacts where email = any($1::text[])`,
      [emails],
    );
    for (const r of rows) existing.set(r.email, { blocked: r.blocked, consent: r.consent });
  }

  const consentSource = meta.declaredConsent ? clampText(meta.consentSource, 200) : null;
  const declared = meta.declaredConsent && consentSource !== null;
  const by_category = emptyCounts();
  let rows_new = 0;
  let rows_updated = 0;
  let rows_suppressed = 0;
  let rows_consent = 0;
  let auto_private = 0;
  const consentEmails: string[] = [];
  const sample: ImportResult['sample'] = [];
  const statusOf = (r: PreparedRow): ImportRowStatus => {
    const ex = existing.get(r.email);
    if (!ex) return 'nowy';
    return ex.blocked ? 'wypisany_lub_zablokowany' : 'aktualizacja';
  };

  for (const r of prepared) {
    by_category[r.auto]++;
    if (r.category === 'prywatny' || r.category === 'do_usuniecia') auto_private++;
    const ex = existing.get(r.email);
    if (ex) rows_updated++;
    else rows_new++;
    const status = statusOf(r);
    if (status === 'wypisany_lub_zablokowany') rows_suppressed++;
    if (declared && status !== 'wypisany_lub_zablokowany' && !ex?.consent) {
      rows_consent++;
      consentEmails.push(r.email);
    }
    if (sample.length < 20) sample.push({ email: r.email, name: r.name, company: r.company, tags: r.tags, category_auto: r.auto, status });
  }

  const base = {
    rows_total: meta.records,
    rows_invalid: meta.invalid,
    rows_unique: prepared.length,
    rows_new,
    rows_updated,
    rows_suppressed,
    rows_consent,
    by_category,
    auto_private,
    sample,
  };
  if (!opts.commit) return { ...base, committed: false, importId: null };

  let createdCount = 0;
  let updatedCount = 0;
  for (let i = 0; i < prepared.length; i += CHUNK) {
    const chunk = prepared.slice(i, i + CHUNK).map((r) => ({
      email: r.email,
      name: r.name,
      company: r.company,
      phone: r.phone,
      position: r.position,
      city: r.city,
      tags: r.tags.join('|'),
      category: r.category,
      auto: r.auto,
    }));
    const res = await q<{ inserted: boolean }>(
      `insert into contacts (email, name, company, phone, position, city, tags, source, category, category_auto,
                             consent_marketing, consent_at, consent_source)
       select r.email, r.name, r.company, r.phone, r.position, r.city,
              case when r.tags = '' then '{}'::text[] else string_to_array(r.tags, '|') end,
              $2::text, r.category, r.auto,
              $3::boolean, case when $3::boolean then now() else null end, $4::text
         from jsonb_to_recordset($1::jsonb) as r(email text, name text, company text, phone text, position text,
                                                 city text, tags text, category text, auto text)
       on conflict (email) do update set
         name = coalesce(nullif(contacts.name, ''), excluded.name),
         company = coalesce(nullif(contacts.company, ''), excluded.company),
         phone = coalesce(nullif(contacts.phone, ''), excluded.phone),
         position = coalesce(nullif(contacts.position, ''), excluded.position),
         city = coalesce(nullif(contacts.city, ''), excluded.city),
         tags = array(select distinct t from unnest(contacts.tags || excluded.tags) as t where t is not null),
         category = case when contacts.category = 'nieprzypisany' and contacts.verified_at is null
                              and excluded.category in ('prywatny','do_usuniecia') then excluded.category else contacts.category end,
         category_auto = coalesce(excluded.category_auto, contacts.category_auto),
         consent_marketing = case when $3::boolean and contacts.unsubscribed_at is null
                                       and contacts.suppressed_reason is null then true
                                  else contacts.consent_marketing end,
         consent_at = case when $3::boolean and contacts.unsubscribed_at is null
                                 and contacts.suppressed_reason is null and not contacts.consent_marketing
                            then now() else contacts.consent_at end,
         consent_source = case when $3::boolean and contacts.unsubscribed_at is null
                                    and contacts.suppressed_reason is null and not contacts.consent_marketing
                               then $4::text else contacts.consent_source end,
         updated_at = now()
       returning (xmax = 0) as inserted`,
      [JSON.stringify(chunk), meta.source, declared, consentSource],
    );
    for (const r of res) {
      if (r.inserted) createdCount++;
      else updatedCount++;
    }
  }

  // Zgody z importu: jeden wpis na adres w rejestrze (tylko te, które faktycznie dostały zgodę).
  for (let i = 0; i < consentEmails.length; i += CHUNK) {
    await q(
      `insert into consent_log (email, event, source, actor_id, detail)
       select e, 'import', $2::text, $3::uuid, $4::text from unnest($1::text[]) as e`,
      [consentEmails.slice(i, i + CHUNK), consentSource, actorId, `import: ${clampText(meta.fileName, 120) ?? 'bez nazwy'}`],
    );
  }

  const imp = await one<{ id: string }>(
    `insert into contact_imports (created_by, file_name, source, declared_consent, consent_source,
                                  rows_total, rows_new, rows_updated, rows_invalid, rows_suppressed)
     values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [
      actorId,
      clampText(meta.fileName, 200),
      meta.source,
      declared,
      consentSource,
      meta.records,
      createdCount,
      updatedCount,
      meta.invalid,
      rows_suppressed,
    ],
  );
  return {
    ...base,
    rows_new: createdCount,
    rows_updated: updatedCount,
    committed: true,
    importId: imp?.id ?? null,
  };
}

