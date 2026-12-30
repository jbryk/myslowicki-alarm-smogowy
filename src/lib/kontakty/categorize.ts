// Propozycja kategorii kontaktu z reguł (czysta funkcja, bez bazy i bez I/O).
// Wynik trafia do `category_auto`. Do `category` przechodzą tylko „prywatny” i „do_usuniecia” (zob. importCategory).
//
// Kolejność reguł (pierwsza pasująca wygrywa):
// 1. Etykiety prywatne (family, friends, Rodzina, Lekarze, Znajomi, Znajomi z pracy) → prywatny
// 2. Domena własna MAS (myslowicki-alarm-smogowy.pl) → do_usuniecia (to zespół, nie wysyłamy do siebie)
// 3. Urząd: .gov.pl, domeny miasta i województwa (myslowice.pl, slaskie.pl), pierwsza etykieta um/ug/uml, słowa urzad/starostwo/powiat/gmina/magistrat
// 4. Szkoła: .edu.pl albo słowa szkola/liceum/przedszkole/uczelnia/uniwersytet/politechnika
// 5. Rada dzielnicy: słowa dzielnica/rada osiedla
// 6. Media: słowa gazeta/radio/telewizja/dziennik/redakcja/portal/polsat/tvn/tvp/rmf/wyborcza/interia/onet
// 7. Instytucja: fundacja, stowarzyszenie, instytut, muzeum, biblioteka, szpital, parafia, ośrodek kultury
// 8. Reszta → nieprzypisany
// Kategorie partner i mieszkaniec nie są wykrywane automatycznie.

import type { ContactCategory } from './model';

export interface CategoryInput {
  email?: string | null;
  company?: string | null;
  /** Etykiety (tagi). Mogą zawierać gwiazdki Google („* family”) i zlepione „A ::: B”. */
  labels?: string[] | null;
}

/** Domena własna MAS: adresy zespołu nie są kontaktami do wysyłki. */
const OWN_DOMAIN = 'myslowicki-alarm-smogowy.pl';
/** Domeny samorządowe z Mysłowic i regionu (oraz ich poddomeny). */
const URZAD_DOMAINS = ['myslowice.pl', 'slaskie.pl', 'katowice.eu', 'jaworzno.pl', 'tychy.pl', 'chorzow.eu'];
const PRIVATE_LABELS = new Set(['family', 'friends', 'rodzina', 'lekarze', 'znajomi', 'znajomi z pracy']);
const URZAD_WORDS = ['urzad', 'starostwo', 'powiat', 'gmina', 'magistrat', 'urzedu miasta'];
const URZAD_FIRST_LABELS = new Set(['um', 'ug', 'uml', 'umk', 'urzad']);
const SZKOLA_WORDS = ['szkol', 'liceum', 'przedszkol', 'uczelni', 'uniwersytet', 'politechnik', 'akademi'];
const RADA_WORDS = ['dzielnic', 'rada osiedla', 'rady osiedla', 'osiedla'];
const MEDIA_WORDS = ['gazeta', 'radio', 'telewiz', 'dziennik', 'redakcj', 'portal', 'polsat', 'tvn', 'tvp', 'rmf', 'wyborcza', 'interia', 'onet'];
const INSTYTUCJA_WORDS = ['fundacj', 'stowarzyszen', 'instytut', 'muzeum', 'biblioteka', 'szpital', 'parafia', 'osrodek kultury'];

/** Małe litery, bez polskich znaków (ą→a, ł→l itd.), do porównań. */
export function foldText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l');
}

/** Czyści pojedynczą etykietę Google: usuwa wiodące gwiazdki i nadmiar spacji. Zwraca oryginalną wielkość liter. */
export function cleanLabel(label: string): string {
  return label.replace(/^\s*\*+\s*/, '').replace(/\s+/g, ' ').trim();
}

/**
 * Rozbija pole etykiet Google („* myContacts ::: Rodzina”) na czyste etykiety.
 * Usuwa systemowe „myContacts” i „starred”, bo nic nie mówią o kontakcie.
 */
export function splitGoogleLabels(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const system = new Set(['mycontacts', 'starred']);
  const out: string[] = [];
  for (const part of raw.split(':::')) {
    const label = cleanLabel(part);
    if (!label || system.has(foldText(label))) continue;
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

function domainOf(email: string): string {
  const at = email.lastIndexOf('@');
  return at > 0 ? email.slice(at + 1).trim().toLowerCase() : '';
}

const inDomain = (domain: string, base: string) => domain === base || domain.endsWith(`.${base}`);

/** Adres z domeny własnej MAS. Taki kontakt to zespół, nie wysyłamy do siebie. */
export function isOwnDomain(email: string | null | undefined): boolean {
  return inDomain(domainOf((email ?? '').toLowerCase()), OWN_DOMAIN);
}

const hasAny = (hay: string, words: string[]) => words.some((w) => hay.includes(w));

function isUrzad(domain: string, hay: string): boolean {
  if (domain === 'gov.pl' || domain.endsWith('.gov.pl')) return true;
  if (URZAD_DOMAINS.some((d) => inDomain(domain, d))) return true;
  const first = domain.split('.')[0] ?? '';
  if (URZAD_FIRST_LABELS.has(first)) return true;
  return hasAny(hay, URZAD_WORDS);
}

/** Propozycja kategorii z reguł. Nigdy nie zwraca partner ani mieszkaniec. */
export function proposeCategory(input: CategoryInput): ContactCategory {
  const labels = (input.labels ?? []).flatMap((l) => l.split(':::')).map((l) => foldText(cleanLabel(l))).filter(Boolean);
  if (labels.some((l) => PRIVATE_LABELS.has(l) || l.startsWith('znajomi'))) return 'prywatny';

  const email = (input.email ?? '').trim().toLowerCase();
  const domain = domainOf(email);
  const hay = foldText(`${domain} ${input.company ?? ''}`);

  if (isOwnDomain(email)) return 'do_usuniecia';
  if (isUrzad(domain, hay)) return 'urzad';
  if (domain.endsWith('.edu.pl') || hasAny(hay, SZKOLA_WORDS)) return 'szkola';
  if (hasAny(hay, RADA_WORDS)) return 'rada_dzielnicy';
  if (hasAny(hay, MEDIA_WORDS)) return 'media';
  if (hasAny(hay, INSTYTUCJA_WORDS)) return 'instytucja';
  return 'nieprzypisany';
}

/**
 * Kategoria zapisywana przy imporcie: tylko „prywatny” i „do_usuniecia” przechodzą od razu (bezpiecznik:
 * kategorie, których nie wysyłamy). Wszystko inne zostaje „nieprzypisany” z propozycją w category_auto.
 */
export function importCategory(auto: ContactCategory | null | undefined): ContactCategory {
  return auto === 'prywatny' || auto === 'do_usuniecia' ? auto : 'nieprzypisany';
}
