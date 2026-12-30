// Parsowanie plików importu kontaktów: CSV ogólny, Google Contacts CSV, vCard.
// Czysta logika, bez bazy. Każdy e-mail z pliku to osobny ImportRow.

import { clampText, normalizeEmail } from '../wspolne/normalize';
import { cleanLabel, foldText, splitGoogleLabels } from './categorize';
import type { ImportRow } from './model';

export const MAX_IMPORT_ROWS = 10000;
/** Limit tekstu pliku (znaki). Vercel ogranicza body żądania do ok. 4,5 MB, stąd 4 MB, nie 5 MB. */
export const MAX_IMPORT_CHARS = 4 * 1024 * 1024;
const MAX_ERRORS = 50;

export type ImportFormat = 'csv' | 'google' | 'vcard';

export interface ParseError {
  /** Numer wiersza CSV (od 2, bo 1 to nagłówek) albo numer wizytówki vCard. */
  line: number;
  reason: string;
}

export interface ParseResult {
  format: ImportFormat;
  /** Poprawne wiersze, jeden e-mail = jeden wiersz. */
  rows: ImportRow[];
  /** Liczba rekordów w pliku (wiersze CSV bez nagłówka, wizytówki vCard). */
  records: number;
  /** Rekordy, z których nie da się zrobić kontaktu (brak lub zły e-mail). */
  invalid: number;
  /** Pierwsze błędy (do pokazania w podglądzie). */
  errors: ParseError[];
  /** Błąd, który dotyczy całego pliku (za duży, brak kolumny e-mail). */
  fatal?: string;
}

const emptyResult = (format: ImportFormat, fatal: string): ParseResult => ({
  format,
  rows: [],
  records: 0,
  invalid: 0,
  errors: [],
  fatal,
});

/** Etykiety: bez gwiazdek, bez duplikatów, z limitem długości i liczby. Separator w bazie to „|”. */
export function normalizeTags(input: unknown): string[] {
  const parts: unknown[] = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[;|]/) : [];
  const out: string[] = [];
  for (const p of parts) {
    if (typeof p !== 'string') continue;
    const label = clampText(cleanLabel(p).replace(/[;|]/g, ' '), 60);
    if (label && !out.includes(label)) out.push(label);
    if (out.length >= 30) break;
  }
  return out;
}

/** Parser RFC 4180: cudzysłowy, „” wewnątrz pola, przecinki i nowe wiersze w cudzysłowach. */
function tokenize(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Pomijamy całkowicie puste wiersze (same separatory albo puste linie).
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

/** Separator z pierwszego wiersza: przecinek, średnik albo tabulator (wygrywa ten, który daje najwięcej pól). */
function detectSeparator(text: string): string {
  const head = text.slice(0, 4000).split(/\r?\n/)[0] ?? '';
  let best = ',';
  let bestCount = 0;
  for (const sep of [',', ';', '\t']) {
    const count = tokenize(head, sep)[0]?.length ?? 0;
    if (count > bestCount) {
      best = sep;
      bestCount = count;
    }
  }
  return best;
}

/** Nagłówek → postać porównawcza: „E-mail 1 - Value” → „e mail 1 value”. */
const headerKey = (h: string) => foldText(h).replace(/[^a-z0-9]+/g, ' ').trim();

const COL = {
  email: ['email', 'e mail', 'e mail address', 'mail', 'adres email', 'adres e mail', 'e mail adres', 'adres mail'],
  name: ['name', 'imie i nazwisko', 'imie nazwisko', 'nazwa', 'osoba', 'kontakt'],
  first: ['imie', 'first name', 'given name'],
  last: ['nazwisko', 'last name', 'family name'],
  company: ['company', 'firma', 'organizacja', 'organization', 'nazwa firmy', 'firma nazwa', 'organization name'],
  phone: ['phone', 'telefon', 'tel', 'telefon komorkowy', 'komorka', 'phone 1 value'],
  position: ['position', 'stanowisko', 'title', 'organization title'],
  city: ['city', 'miasto', 'miejscowosc', 'address 1 city'],
  tags: ['tags', 'tagi', 'etykiety', 'labels', 'grupy'],
} as const;

const clean = (v: string | undefined) => (v ?? '').trim();

function tooMany(records: number): string | null {
  return records > MAX_IMPORT_ROWS ? `Za dużo wierszy w pliku (maks. ${MAX_IMPORT_ROWS.toLocaleString('pl-PL').replace(/,/g, ' ')}).` : null;
}

/** Parsuje CSV (ogólny albo Google Contacts). Format rozpoznaje po nagłówkach. */
export function parseCsv(raw: string): ParseResult {
  const text = raw.replace(/^\uFEFF/, '');
  const all = tokenize(text, detectSeparator(text));
  if (!all.length) return emptyResult('csv', 'Plik jest pusty.');
  const header = all[0].map(headerKey);
  const body = all.slice(1);
  const big = tooMany(body.length);
  if (big) return emptyResult('csv', big);

  // Format Google rozpoznajemy po kolumnach „E-mail N - Value”. Samo „First Name” ma też Outlook i zwykły CSV,
  // a parser Google bez tych kolumn odrzuciłby wszystkie wiersze.
  const isGoogle = header.some((h) => /^e mail \d+ value$/.test(h));
  if (isGoogle) return parseGoogle(header, body);

  const pick = (names: readonly string[]) => header.findIndex((h) => (names as readonly string[]).includes(h));
  const iEmail = pick(COL.email);
  if (iEmail < 0) return emptyResult('csv', 'Brak kolumny z adresem e-mail (nagłówek „email”).');
  const iName = pick(COL.name);
  const iFirst = pick(COL.first);
  const iLast = pick(COL.last);
  const iCompany = pick(COL.company);
  const iPhone = pick(COL.phone);
  const iPosition = pick(COL.position);
  const iCity = pick(COL.city);
  const iTags = pick(COL.tags);

  const rows: ImportRow[] = [];
  const errors: ParseError[] = [];
  let invalid = 0;
  body.forEach((rec, i) => {
    const line = i + 2;
    const get = (ix: number) => (ix >= 0 ? clean(rec[ix]) : '');
    const email = normalizeEmail(get(iEmail));
    if (!email) {
      invalid++;
      if (errors.length < MAX_ERRORS) errors.push({ line, reason: get(iEmail) ? 'Nieprawidłowy e-mail' : 'Brak e-mail' });
      return;
    }
    const nameFromParts = [get(iFirst), get(iLast)].filter(Boolean).join(' ');
    rows.push({
      email,
      name: clampText(get(iName), 200) ?? clampText(nameFromParts, 200),
      company: clampText(get(iCompany), 200),
      phone: clampText(get(iPhone), 40),
      position: clampText(get(iPosition), 200),
      city: clampText(get(iCity), 120),
      tags: normalizeTags(get(iTags)),
    });
  });
  return { format: 'csv', rows, records: body.length, invalid, errors };
}

/** Google Contacts CSV: kilka kolumn „E-mail N - Value” → osobny wiersz na każdy adres. */
function parseGoogle(header: string[], body: string[][]): ParseResult {
  const idx = (name: string) => header.indexOf(name);
  const emailCols = header.map((h, i) => (/^e mail \d+ value$/.test(h) ? i : -1)).filter((i) => i >= 0);
  const phoneCols = header.map((h, i) => (/^phone \d+ value$/.test(h) ? i : -1)).filter((i) => i >= 0);
  const labelCols = header.map((h, i) => (h === 'labels' || h.startsWith('group membership') ? i : -1)).filter((i) => i >= 0);
  const iFirst = header.indexOf('given name') >= 0 ? idx('given name') : idx('first name');
  const iLast = header.indexOf('family name') >= 0 ? idx('family name') : idx('last name');
  const iMiddle = idx('additional name') >= 0 ? idx('additional name') : idx('middle name');
  const iName = idx('name');
  const iCompany = idx('organization name');
  const iPosition = idx('organization title');
  const iCity = idx('address 1 city');

  const rows: ImportRow[] = [];
  const errors: ParseError[] = [];
  let invalid = 0;
  body.forEach((rec, i) => {
    const line = i + 2;
    const get = (ix: number) => (ix >= 0 ? clean(rec[ix]) : '');
    const name =
      clampText(get(iName), 200) ??
      clampText([get(iFirst), get(iMiddle), get(iLast)].filter(Boolean).join(' '), 200);
    const company = clampText(get(iCompany), 200);
    const position = clampText(get(iPosition), 200);
    const city = clampText(get(iCity), 120);
    const phone = clampText(phoneCols.map((c) => get(c)).find(Boolean) ?? '', 40);
    const tags = normalizeTags(splitGoogleLabels(labelCols.map((c) => get(c)).filter(Boolean).join(' ::: ')));

    const rawEmails = [...new Set(emailCols.map((c) => get(c)).filter(Boolean))];
    if (!rawEmails.length) {
      invalid++;
      if (errors.length < MAX_ERRORS) errors.push({ line, reason: 'Brak e-mail' });
      return;
    }
    for (const raw of rawEmails) {
      const email = normalizeEmail(raw);
      if (!email) {
        invalid++;
        if (errors.length < MAX_ERRORS) errors.push({ line, reason: 'Nieprawidłowy e-mail' });
        continue;
      }
      rows.push({ email, name, company, phone, position, city, tags });
    }
  });
  return { format: 'google', rows, records: body.length, invalid, errors };
}

/** Rozdziela wartość vCard po nieescapowanym separatorze i odescapowuje każdą część. */
function vcardParts(value: string, sep: string): string[] {
  return value
    .split(new RegExp(`(?<!\\\\)${sep}`))
    .map((p) => p.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim());
}

/** vCard (wersje 2.1–4.0): EMAIL, FN, N, ORG, TITLE, TEL, ADR (miasto), CATEGORIES. */
export function parseVcard(raw: string): ParseResult {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
  const cards: Record<string, string[] | string>[] = [];
  let card: Record<string, string[] | string> | null = null;
  for (const line of text.split('\n')) {
    const up = line.trim().toUpperCase();
    if (up === 'BEGIN:VCARD') {
      card = { emails: [] };
      continue;
    }
    if (up === 'END:VCARD') {
      if (card) cards.push(card);
      card = null;
      continue;
    }
    if (!card) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).split(';')[0].split('.').pop()!.toUpperCase();
    const value = line.slice(colon + 1);
    const emails = card.emails as string[];
    if (key === 'EMAIL') emails.push(value.replace(/^mailto:/i, '').trim());
    else if (key === 'FN') card.fn = vcardParts(value, ';')[0] ?? '';
    else if (key === 'N') {
      const [last = '', first = ''] = vcardParts(value, ';');
      card.n = [first, last].filter(Boolean).join(' ');
    } else if (key === 'ORG') card.org = vcardParts(value, ';')[0] ?? '';
    else if (key === 'TITLE') card.title = vcardParts(value, ';')[0] ?? '';
    else if (key === 'TEL' && !card.tel) card.tel = vcardParts(value, ';')[0] ?? '';
    else if (key === 'ADR' && !card.city) card.city = vcardParts(value, ';')[3] ?? '';
    else if (key === 'CATEGORIES') card.cats = vcardParts(value, ',');
  }
  const big = tooMany(cards.length);
  if (big) return emptyResult('vcard', big);

  const rows: ImportRow[] = [];
  const errors: ParseError[] = [];
  let invalid = 0;
  cards.forEach((c, i) => {
    const line = i + 1;
    const emails = [...new Set((c.emails as string[]).filter(Boolean))];
    if (!emails.length) {
      invalid++;
      if (errors.length < MAX_ERRORS) errors.push({ line, reason: 'Brak e-mail' });
      return;
    }
    const name = clampText(((c.fn as string) || (c.n as string) || '').trim(), 200);
    const tags = normalizeTags((c.cats as string[] | undefined) ?? []);
    for (const raw of emails) {
      const email = normalizeEmail(raw);
      if (!email) {
        invalid++;
        if (errors.length < MAX_ERRORS) errors.push({ line, reason: 'Nieprawidłowy e-mail' });
        continue;
      }
      rows.push({
        email,
        name,
        company: clampText(c.org, 200),
        phone: clampText(c.tel, 40),
        position: clampText(c.title, 200),
        city: clampText(c.city, 120),
        tags,
      });
    }
  });
  return { format: 'vcard', rows, records: cards.length, invalid, errors };
}

/** Wybiera parser po zawartości: vCard zaczyna się od BEGIN:VCARD, reszta to CSV. */
export function parseImport(raw: string): ParseResult {
  if (raw.length > MAX_IMPORT_CHARS) {
    return emptyResult('csv', 'Plik jest za duży (maks. 4 MB).');
  }
  const head = raw.replace(/^\uFEFF/, '').trimStart().slice(0, 40);
  return /^BEGIN:VCARD/i.test(head) ? parseVcard(raw) : parseCsv(raw);
}
