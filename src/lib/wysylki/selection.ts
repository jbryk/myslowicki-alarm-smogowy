import { one, q } from '../panel/db';
import {
  isContactCategory,
  isContactSource,
  REQUIRE_CONSENT,
  SKIP_REASON_LABELS,
  type ContactCategory,
  type ContactSource,
  type SkipReason,
} from '../kontakty/model';
import { clampText } from '../wspolne/normalize';
import { requireUuid, UUID_RE, WysylkiError } from './guard';

// Wybór odbiorców kampanii: zaznaczenie zapisywane od razu w campaign_selection.
// Filtr kontaktów jest taki sam jak w widoku Kontakty (kategorie, źródło, etykieta, lista, szukaj, zgoda).

export interface ContactFilter {
  categories?: ContactCategory[];
  source?: ContactSource;
  tag?: string;
  listId?: string;
  q?: string;
  consentOnly?: boolean;
}

export interface SelectionRow {
  id: string;
  email: string;
  name: string | null;
  company: string | null;
  category: ContactCategory;
  source: ContactSource;
  consent_marketing: boolean;
  unsubscribed_at: string | null;
  suppressed_reason: string | null;
  selected: boolean;
  reason: SkipReason | null;
}

export type SelectionOp = 'add' | 'remove' | 'zapisz_liste' | 'dodaj_liste';

/** Filtr z dowolnego wejścia (JSON z żądania albo parametry adresu). Nieprawidłowe wartości są pomijane. */
export function normalizeFilter(raw: unknown): ContactFilter {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const filter: ContactFilter = {};
  if (Array.isArray(r.categories)) {
    const cats = r.categories.filter(isContactCategory);
    if (cats.length) filter.categories = [...new Set(cats)];
  }
  if (isContactSource(r.source)) filter.source = r.source;
  const tag = clampText(r.tag, 80);
  if (tag) filter.tag = tag;
  if (typeof r.listId === 'string' && UUID_RE.test(r.listId)) filter.listId = r.listId;
  const search = clampText(r.q, 100);
  if (search) filter.q = search;
  if (r.consentOnly === true || r.consentOnly === '1' || r.consentOnly === 'true') filter.consentOnly = true;
  return filter;
}

/** Filtr z parametrów adresu: kategoria (wielokrotnie), zrodlo, tag, lista, q, zgoda=1. */
export function filterFromSearch(sp: URLSearchParams): ContactFilter {
  return normalizeFilter({
    categories: sp.getAll('kategoria'),
    source: sp.get('zrodlo'),
    tag: sp.get('tag'),
    listId: sp.get('lista'),
    q: sp.get('q'),
    consentOnly: sp.get('zgoda'),
  });
}

/**
 * Warunek SQL dla tabeli `contacts` z aliasem `c`. Parametry numerowane od `start`.
 * Pusty filtr = wszystkie kontakty.
 */
export function contactWhere(filter: ContactFilter, start = 1): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const parts: string[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${start + params.length - 1}`;
  };

  if (filter.categories?.length) parts.push(`c.category = any(${p(filter.categories)}::text[])`);
  if (filter.source) parts.push(`c.source = ${p(filter.source)}`);
  if (filter.tag) parts.push(`${p(filter.tag)} = any(c.tags)`);
  if (filter.listId) {
    parts.push(
      `exists (select 1 from contact_list_members m where m.list_id = ${p(filter.listId)}::uuid and m.contact_id = c.id)`,
    );
  }
  if (filter.q) {
    const like = `%${filter.q.replace(/[\\%_]/g, '\\$&')}%`;
    const ph = p(like);
    parts.push(`(c.name ilike ${ph} or c.company ilike ${ph} or c.email ilike ${ph})`);
  }
  if (filter.consentOnly) parts.push('c.consent_marketing');

  return { sql: parts.length ? parts.join(' and ') : 'true', params };
}

/** Powód pominięcia po stronie SQL. Kolejność WHEN musi odpowiadać marketabilityReason() z model.ts. */
const REASON_SQL = `case
  when c.category in ('prywatny','do_usuniecia') then 'kategoria'
  when not c.consent_marketing${REQUIRE_CONSENT ? '' : " and c.category in ('nieprzypisany','mieszkaniec')"} then 'brak_zgody'
  when c.unsubscribed_at is not null then 'wypisany'
  when c.suppressed_reason is not null then 'zablokowany'
  else 'ok' end`;

export interface SelectionSummary {
  selected: number;
  matching: number;
  ok: number;
  skipped: Record<SkipReason, number>;
}

async function requireDraft(campaignId: string): Promise<void> {
  const row = await one<{ status: string }>(`select status from campaigns where id = $1`, [campaignId]);
  if (!row) throw new WysylkiError('Nie znaleziono wysyłki.', 404);
  if (row.status !== 'szkic') throw new WysylkiError('Odbiorców można zmieniać tylko w szkicu wysyłki.', 409);
}

/** Liczniki: zaznaczone, pasujące do filtra, spełniające warunek wysyłki i pominięte wg powodu. */
export async function selectionSummary(campaignId: string, filter: ContactFilter): Promise<SelectionSummary> {
  const f = contactWhere(filter, 1);
  const [sel, match, reasons] = await Promise.all([
    one<{ n: number }>(`select count(*)::int as n from campaign_selection where campaign_id = $1`, [campaignId]),
    one<{ n: number }>(`select count(*)::int as n from contacts c where ${f.sql}`, f.params),
    q<{ reason: string; n: number }>(
      `select ${REASON_SQL} as reason, count(*)::int as n
         from campaign_selection s join contacts c on c.id = s.contact_id
        where s.campaign_id = $1 group by 1`,
      [campaignId],
    ),
  ]);
  const skipped: Record<SkipReason, number> = { brak_zgody: 0, wypisany: 0, zablokowany: 0, kategoria: 0 };
  let ok = 0;
  for (const r of reasons) {
    if (r.reason === 'ok') ok = r.n;
    else if (r.reason in skipped) skipped[r.reason as SkipReason] = r.n;
  }
  return { selected: sel?.n ?? 0, matching: match?.n ?? 0, ok, skipped };
}

/** Grupy do wyboru przy tworzeniu wysyłki: ile adresów w kategorii i na liście naprawdę dostanie wiadomość. */
export async function recipientGroups() {
  const [categories, lists] = await Promise.all([
    q<{ category: ContactCategory; n: number }>(
      `select c.category, count(*)::int as n from contacts c where ${REASON_SQL} = 'ok' group by 1`,
    ),
    q<{ id: string; name: string; n: number }>(
      `select l.id, l.name, (count(c.id) filter (where ${REASON_SQL} = 'ok'))::int as n
         from contact_lists l
         left join contact_list_members m on m.list_id = l.id
         left join contacts c on c.id = m.contact_id
        group by l.id order by l.name`,
    ),
  ]);
  return { categories, lists };
}

/**
 * Odbiorcy wybrani już przy tworzeniu wysyłki: kategorie, listy i konkretne kontakty (suma, bez powtórzeń).
 * Nieznana kategoria to błąd, a nie pusty filtr, bo pusty filtr oznaczałby całą bazę.
 */
export async function addInitialRecipients(
  campaignId: string,
  r: { categories: ContactCategory[]; listIds: string[]; ids: string[] },
): Promise<void> {
  if (r.categories.length) await changeSelection(campaignId, { op: 'add', filter: { categories: r.categories } });
  for (const listId of r.listIds) await changeSelection(campaignId, { op: 'dodaj_liste', listId });
  if (r.ids.length) await changeSelection(campaignId, { op: 'add', ids: r.ids });
}

/** Widok kroku „Odbiorcy”: wiersze z flagą zaznaczenia i liczniki. */
export async function loadSelectionView(
  campaignId: string,
  filter: ContactFilter,
  limit: number,
  offset: number,
) {
  const w = contactWhere(filter, 2);
  const rows = await q<Omit<SelectionRow, 'selected' | 'reason'> & { selected: boolean; reason: string }>(
    `select c.id, c.email, c.name, c.company, c.category, c.source, c.consent_marketing,
            c.unsubscribed_at, c.suppressed_reason,
            (s.contact_id is not null) as selected,
            ${REASON_SQL} as reason
       from contacts c
       left join campaign_selection s on s.campaign_id = $1 and s.contact_id = c.id
      where ${w.sql}
      order by c.name asc nulls last, c.email
      limit ${limit} offset ${offset}`,
    [campaignId, ...w.params],
  );
  const summary = await selectionSummary(campaignId, filter);
  const lists = await q<{ id: string; name: string; n: number }>(
    `select l.id, l.name, count(m.contact_id)::int as n
       from contact_lists l left join contact_list_members m on m.list_id = l.id
      group by l.id order by l.name`,
  );
  return {
    rows: rows.map((r): SelectionRow => ({
      ...r,
      selected: Boolean(r.selected),
      reason: r.reason === 'ok' ? null : (r.reason as SkipReason),
    })),
    summary,
    lists,
    labels: SKIP_REASON_LABELS,
  };
}

/** Zmiana zaznaczenia: add/remove po filtrze albo po ids, zapis jako lista, dodanie listy. Tylko w szkicu. */
export async function changeSelection(
  campaignId: string,
  body: { op?: unknown; filter?: unknown; ids?: unknown; name?: unknown; listId?: unknown },
): Promise<{ changed: number; listId?: string }> {
  await requireDraft(campaignId);
  const op = body.op as SelectionOp;

  if (op === 'add' || op === 'remove') {
    const byIds = Array.isArray(body.ids);
    let ids: string[] = [];
    if (byIds) {
      ids = (body.ids as unknown[]).map((v) => requireUuid(v, 'identyfikator kontaktu'));
      if (ids.length > 5000) throw new WysylkiError('Za dużo kontaktów naraz (max 5000).', 400);
    }
    if (op === 'add') {
      if (byIds) {
        const rows = await q<{ contact_id: string }>(
          `insert into campaign_selection (campaign_id, contact_id)
           select $1::uuid, c.id from contacts c where c.id = any($2::uuid[])
           on conflict do nothing returning contact_id`,
          [campaignId, ids],
        );
        return { changed: rows.length };
      }
      const w = contactWhere(normalizeFilter(body.filter), 2);
      const inserted = await q<{ contact_id: string }>(
        `insert into campaign_selection (campaign_id, contact_id)
         select $1::uuid, c.id from contacts c where ${w.sql}
         on conflict do nothing returning contact_id`,
        [campaignId, ...w.params],
      );
      return { changed: inserted.length };
    }
    if (byIds) {
      const removed = await q<{ contact_id: string }>(
        `delete from campaign_selection where campaign_id = $1 and contact_id = any($2::uuid[]) returning contact_id`,
        [campaignId, ids],
      );
      return { changed: removed.length };
    }
    const w = contactWhere(normalizeFilter(body.filter), 2);
    const removed = await q<{ contact_id: string }>(
      `delete from campaign_selection s using contacts c
        where s.campaign_id = $1 and s.contact_id = c.id and ${w.sql}
        returning s.contact_id`,
      [campaignId, ...w.params],
    );
    return { changed: removed.length };
  }

  if (op === 'zapisz_liste') {
    const name = clampText(body.name, 120);
    if (!name) throw new WysylkiError('Podaj nazwę listy.', 400);
    const row = await one<{ id: string; n: number }>(
      `with l as (insert into contact_lists (name) values ($2) returning id),
            m as (insert into contact_list_members (list_id, contact_id)
                  select l.id, s.contact_id from l cross join campaign_selection s
                   where s.campaign_id = $1
                  on conflict do nothing returning 1)
       select l.id, (select count(*)::int from m) as n from l`,
      [campaignId, name],
    );
    if (!row) throw new WysylkiError('Nie udało się zapisać listy.', 500);
    return { changed: row.n, listId: row.id };
  }

  if (op === 'dodaj_liste') {
    const listId = requireUuid(body.listId, 'identyfikator listy');
    const added = await q<{ contact_id: string }>(
      `insert into campaign_selection (campaign_id, contact_id)
       select $1::uuid, m.contact_id from contact_list_members m where m.list_id = $2
       on conflict do nothing returning contact_id`,
      [campaignId, listId],
    );
    return { changed: added.length };
  }

  throw new WysylkiError('Nieznana operacja.', 400);
}
