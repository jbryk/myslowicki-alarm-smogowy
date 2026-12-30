import { parse, stringify } from 'yaml';

// Schematy treści strony MAS. Walidacja działa PRZED zapisem do repozytorium,
// żeby błędny wpis nie zepsuł budowania strony (Astro sprawdza te same pola przy buildzie).

// Katalogi i pliki treści w repozytorium (ścieżki względem katalogu głównego).
export const AKTUALNOSCI_DIR = 'src/content/aktualnosci';
export const OS_CZASU_PLIK = 'src/data/timeline.json';

export const KATEGORIE = ['Start', 'Petycja', 'Spotkanie', 'Edukacja', 'Pomiary', 'Akcja', 'Współpraca', 'Media'] as const;
export const MAX_WYDARZEN = 500;
export const MAX_ZDJECIE_BAJTY = 2.5 * 1024 * 1024; // całe żądanie musi mieścić się w limicie Vercel (4,5 MB)

const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,199}$/;
// Zdjęcie: tylko plik z katalogu okladki (nowe) albo prace (stare, z WordPressa), bez ścieżek i „..”.
const OBRAZ_RE = /^\/(okladki|prace)\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpe?g|png|webp|gif|svg|avif)$/i;
export const SAFE_PLIK_RE = /^[a-z0-9][a-z0-9._-]{0,100}\.(jpe?g|png|webp)$/i;

/**
 * Zabronione w treści Markdown: aktywne elementy HTML, obsługa zdarzeń (onerror, onload…) w znacznikach
 * i adresy javascript:/vbscript:/data:text/html. Panel zapisuje zwykły tekst i Markdown; obrazy wstawiamy
 * składnią Markdown, a nie znacznikiem <img>. Treść trafia na stronę przez Astro <Content />, więc to jedyna bariera.
 */
const NIEBEZPIECZNE_HTML = new RegExp(
  [
    '<\\s*\\/?\\s*(script|iframe|object|embed|style|form|link|meta|svg|math|base|img|frame|frameset|applet)\\b',
    '<[^>]*\\son[a-z]+\\s*=',
    '(javascript|vbscript)\\s*:',
    'data\\s*:\\s*text\\/html',
  ].join('|'),
  'i',
);

// Jedyny dozwolony iframe: film z YouTube (tryb bez śledzenia), tylko z atrybutami w cudzysłowach z tej listy.
const FILM_YOUTUBE =
  /<iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{6,20}"(?:\s+(?:title|loading|allow|width|height|referrerpolicy)="[^"<>]*"|\s+allowfullscreen(?:="")?)*\s*>\s*<\/iframe>/g;

/** Encje HTML (&#106; &#x6a; &colon; …) na znaki, żeby nie dało się nimi ukryć adresu javascript:. */
const bezEncji = (s: string) =>
  s
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_m, h: string) => znak(parseInt(h, 16)))
    .replace(/&#(\d{1,7});?/g, (_m, d: string) => znak(parseInt(d, 10)))
    .replace(/&colon;/gi, ':')
    .replace(/&(tab|newline);/gi, '')
    .replace(/&lpar;/gi, '(');
const znak = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');

/** Czy treść zawiera niedozwolony HTML albo adres wykonujący kod. Film z YouTube jest dozwolony. */
export function niebezpiecznaTresc(tekst: string): boolean {
  const t = tekst.replace(FILM_YOUTUBE, ' film ');
  const jawna = bezEncji(t);
  // Przeglądarka pomija znaki sterujące w adresie (java\tscript:), więc sprawdzamy też wersję bez nich.
  return [t, jawna, jawna.replace(/[\u0000-\u001f\u007f]/g, '')].some((s) => NIEBEZPIECZNE_HTML.test(s));
}

export interface Aktualnosc {
  tytul: string;
  data: string;
  opis: string;
  obraz: string;
  autor: string;
  body: string;
}

export const AKTUALNOSC_DOMYSLNY_AUTOR = 'Mysłowicki Alarm Smogowy';

/** Zamienia tytuł na nazwę pliku: małe litery bez polskich znaków, myślniki, do 80 znaków. */
export function slugify(s: string) {
  return s
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Sprawdza dane aktualności z edytora. Zwraca oczyszczone pola albo listę błędów po polsku. */
export function walidujAktualnosc(input: Record<string, unknown>): { value?: Aktualnosc; errors: string[] } {
  const errors: string[] = [];
  const tytul = str(input.tytul);
  const data = str(input.data);
  const opis = str(input.opis);
  const obraz = str(input.obraz);
  const autor = str(input.autor) || AKTUALNOSC_DOMYSLNY_AUTOR;
  const body = typeof input.body === 'string' ? input.body.replace(/\r\n/g, '\n').trim() : '';

  if (!tytul) errors.push('Uzupełnij tytuł.');
  if (tytul.length > 150) errors.push('Tytuł: maks. 150 znaków.');
  if (!DATA_RE.test(data) || Number.isNaN(Date.parse(data))) errors.push('Podaj poprawną datę (RRRR-MM-DD).');
  if (opis.length > 300) errors.push('Zajawka: maks. 300 znaków.');
  if (obraz && !OBRAZ_RE.test(obraz)) errors.push('Nieprawidłowa ścieżka zdjęcia.');
  if (autor.length > 100) errors.push('Autor: maks. 100 znaków.');
  if (!body) errors.push('Treść aktualności nie może być pusta.');
  if (body.length > 60000) errors.push('Treść: maks. 60 000 znaków.');
  if (niebezpiecznaTresc(body)) errors.push('Treść zawiera niedozwolony kod HTML (np. script). Z osadzeń dozwolony jest tylko film z YouTube.');

  if (errors.length) return { errors };
  return { value: { tytul, data, opis, obraz, autor, body }, errors };
}

/** Plik aktualności: nagłówek YAML (kolejność jak w istniejących wpisach), data bez cudzysłowów. */
export function aktualnoscNaPlik(a: Aktualnosc) {
  const pola: string[] = [`tytul: ${yamlScalar(a.tytul)}`, `data: ${a.data}`];
  if (a.opis) pola.push(`opis: ${yamlScalar(a.opis)}`);
  if (a.obraz) pola.push(`obraz: ${yamlScalar(a.obraz)}`);
  pola.push(`autor: ${yamlScalar(a.autor)}`);
  return `---\n${pola.join('\n')}\n---\n${a.body}\n`;
}

/** Odczyt pliku aktualności (do formularza). Nieznane pola są ignorowane. */
export function aktualnoscZPliku(text: string): Aktualnosc {
  const m = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta = (m ? parse(m[1]) : {}) as Record<string, unknown> | null;
  const d = meta?.data;
  return {
    tytul: String(meta?.tytul ?? ''),
    data: d instanceof Date ? d.toISOString().slice(0, 10) : String(d ?? '').slice(0, 10),
    opis: String(meta?.opis ?? ''),
    obraz: String(meta?.obraz ?? ''),
    autor: String(meta?.autor ?? AKTUALNOSC_DOMYSLNY_AUTOR),
    body: (m ? m[2] : text).trim(),
  };
}

const yamlScalar = (v: string) => stringify(v, { lineWidth: 0 }).trimEnd();

export interface Wydarzenie {
  rok: string;
  data: string;
  tytul: string;
  opis: string;
  kat: (typeof KATEGORIE)[number];
  kamien?: boolean;
}

/** Sprawdza całą oś czasu przed zapisem. Zwraca czyste wpisy (kolejność zachowana). */
export function walidujOsCzasu(input: unknown): { value?: Wydarzenie[]; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(input)) return { errors: ['Nieprawidłowe dane osi czasu.'] };
  if (input.length > MAX_WYDARZEN) return { errors: [`Oś czasu może mieć najwyżej ${MAX_WYDARZEN} wpisów.`] };

  const value: Wydarzenie[] = [];
  input.forEach((raw, i) => {
    const nr = `Wpis ${i + 1}`;
    const w = (raw ?? {}) as Record<string, unknown>;
    const rok = str(w.rok);
    const data = str(w.data);
    const tytul = str(w.tytul);
    const opis = str(w.opis);
    const kat = str(w.kat);
    const before = errors.length;
    if (!/^\d{4}$/.test(rok)) errors.push(`${nr}: rok to cztery cyfry.`);
    if (!data || data.length > 80) errors.push(`${nr}: podaj datę tekstem (do 80 znaków).`);
    if (!tytul || tytul.length > 150) errors.push(`${nr}: tytuł jest wymagany (do 150 znaków).`);
    if (!opis || opis.length > 800) errors.push(`${nr}: opis jest wymagany (do 800 znaków).`);
    if (!(KATEGORIE as readonly string[]).includes(kat)) errors.push(`${nr}: wybierz kategorię z listy.`);
    if (w.kamien !== undefined && typeof w.kamien !== 'boolean') errors.push(`${nr}: pole kamienia milowego musi być tak/nie.`);
    if (niebezpiecznaTresc(`${data} ${tytul} ${opis}`)) errors.push(`${nr}: niedozwolony kod HTML.`);
    if (errors.length === before) {
      const e: Wydarzenie = { rok, data, tytul, opis, kat: kat as Wydarzenie['kat'] };
      if (w.kamien === true) e.kamien = true;
      value.push(e);
    }
  });
  if (errors.length) return { errors };
  return { value, errors };
}

/** Plik timeline.json: tablica wpisów z wcięciem, jak w repozytorium. */
export const osCzasuNaPlik = (w: Wydarzenie[]) => JSON.stringify(w, null, 2) + '\n';
