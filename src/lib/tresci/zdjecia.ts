import { createBlob, listDir, type Change } from './github';
import { MAX_ZDJECIE_BAJTY, SAFE_PLIK_RE } from './schema';

// Zdjęcia do aktualności trafiają do public/okladki (jak w public/cms/config.yml).
// Sprawdzamy nazwę, rozmiar i to, że zawartość naprawdę jest obrazem (nagłówek pliku), a nie np. HTML.
export const OKLADKI_DIR = 'public/okladki';

export interface ZdjecieWejscie {
  nazwa: string;
  base64: string;
}

type Wynik = { change: Change; publicPath: string } | { error: string };

/** Sprawdza i przygotowuje zdjęcie do commita. Zwraca zmianę dla GitHuba albo komunikat błędu. */
export async function przygotujZdjecie(z: ZdjecieWejscie): Promise<Wynik> {
  const nazwa = String(z.nazwa ?? '').trim().toLowerCase();
  if (!SAFE_PLIK_RE.test(nazwa)) return { error: 'Zdjęcie: nazwa pliku może zawierać małe litery, cyfry, kropki i myślniki (jpg, png lub webp).' };
  const b64 = typeof z.base64 === 'string' ? z.base64.replace(/^data:[^,]*,/, '') : '';
  if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) return { error: 'Zdjęcie jest uszkodzone. Wybierz plik ponownie.' };

  const bajty = Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0));
  if (bajty.length > MAX_ZDJECIE_BAJTY) return { error: 'Zdjęcie jest za duże (maks. 2,5 MB). Zmniejsz je i wgraj ponownie.' };
  if (!zgodnyZNaglowkiem(nazwa, bajty)) return { error: 'Plik nie jest zgodny z rozszerzeniem: wybierz prawdziwe zdjęcie jpg, png lub webp.' };

  // Nie nadpisujemy cudzego pliku o tej samej nazwie.
  const istniejace = await listDir(OKLADKI_DIR);
  if (istniejace.some((f) => f.name.toLowerCase() === nazwa)) return { error: 'Zdjęcie o tej nazwie już jest. Zmień nazwę pliku i spróbuj ponownie.' };

  const sha = await createBlob(b64.replace(/\s/g, ''));
  return { change: { path: `${OKLADKI_DIR}/${nazwa}`, sha }, publicPath: `/okladki/${nazwa}` };
}

function zgodnyZNaglowkiem(nazwa: string, b: Uint8Array) {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = ascii(0, 4) === '\x89PNG';
  const webp = ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
  if (nazwa.endsWith('.png')) return png;
  if (nazwa.endsWith('.webp')) return webp;
  return jpeg;
}
