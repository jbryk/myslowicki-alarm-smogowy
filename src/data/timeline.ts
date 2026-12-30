import danePliku from './timeline.json';

// Oś czasu: dane są w timeline.json (edytowane z panelu, zapis commitem na main).
// Ten plik zostawia typy i eksporty używane na stronach (index, historia).
export type Kategoria =
  | 'Start' | 'Petycja' | 'Spotkanie' | 'Edukacja' | 'Pomiary' | 'Akcja' | 'Współpraca' | 'Media';

export const kategorie: Kategoria[] = ['Start', 'Petycja', 'Spotkanie', 'Edukacja', 'Pomiary', 'Akcja', 'Współpraca', 'Media'];

export interface Wydarzenie {
  rok: string;
  data: string;
  tytul: string;
  opis: string;
  kat: Kategoria;
  kamien?: boolean;
}

// Wpisy z JSON są sprawdzane przy zapisie w panelu (src/lib/tresci/schema.ts), więc rzutowanie jest bezpieczne.
export const wydarzenia: Wydarzenie[] = danePliku as Wydarzenie[];

export const kamienie = wydarzenia.filter((w) => w.kamien);
