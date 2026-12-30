// Dane nadawcy wysyłek MAS. Celowo w jednym miejscu, bez danych innych podmiotów.
// Adres pocztowy nadawcy (wymagany w stopce wiadomości) podaje zmienna NADAWCA_ADRES w Vercel,
// np. „ul. ..., 41-400 Mysłowice”. Bez niej stopka ma tylko nazwę i e-mail, a panel ostrzega przed potwierdzeniem.

import { env } from '../panel/db';

export const NADAWCA_NAZWA = 'Mysłowicki Alarm Smogowy';
export const NADAWCA_EMAIL = 'kontakt@myslowicki-alarm-smogowy.pl';
export const SITE = 'https://myslowicki-alarm-smogowy.pl';

/** Adres pocztowy nadawcy z env NADAWCA_ADRES albo null (wtedy stopka go nie zawiera). */
export function nadawcaAdres(): string | null {
  return env('NADAWCA_ADRES')?.trim() || null;
}
