// Tabele panelu: pokazywanie i ukrywanie kolumn, zmiana szerokości (przeciągnij krawędź nagłówka)
// oraz filtry w nagłówku. Ustawienia pamięta przeglądarka (localStorage, osobny klucz dla każdej tabeli).
//
// Wymagany HTML: <table id="…"> z komórkami [data-col="klucz"], menu z input[data-col-toggle="klucz"],
// przycisk #cols-reset i (opcjonalnie) <style is:inline id="col-hide">. Style: panel.css („Tabele z kolumnami”).

export interface ColumnsOptions {
  /** id tabeli. */
  tableId: string;
  /** Prefiks kluczy w localStorage, np. „panel-kontakty”. */
  storageKey: string;
  /** Kolumny ukryte, dopóki użytkownik nie wybierze inaczej. */
  defaultHidden?: string[];
}

function load<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') as T | null;
  } catch {
    return null;
  }
}

export function initColumns(opts: ColumnsOptions): void {
  const table = document.getElementById(opts.tableId) as HTMLTableElement | null;
  if (!table) return;
  const heads = [...table.querySelectorAll<HTMLTableCellElement>('thead tr:first-child th')];
  const hideStyle =
    (document.getElementById('col-hide') as HTMLStyleElement | null) ?? document.head.appendChild(document.createElement('style'));
  const KEY_W = `${opts.storageKey}-kolumny`;
  const KEY_H = `${opts.storageKey}-ukryte`;
  const known = new Set(heads.map((h) => h.dataset.col).filter(Boolean) as string[]);
  const hidden = new Set<string>((load<string[]>(KEY_H) ?? opts.defaultHidden ?? []).filter((c) => known.has(c)));
  const visible = (th: HTMLTableCellElement) => !hidden.has(th.dataset.col ?? '');
  const sumWidth = () => heads.filter(visible).reduce((a, h) => a + parseFloat(h.style.width || '0'), 0);
  const toggles = () => [...document.querySelectorAll<HTMLInputElement>('input[data-col-toggle]')];

  const applyHidden = () => {
    hideStyle.textContent = [...hidden].map((c) => `#${opts.tableId} [data-col="${c}"]{display:none}`).join('');
    toggles().forEach((i) => (i.checked = !hidden.has(i.dataset.colToggle!)));
    if (table.classList.contains('is-fixed')) table.style.width = `${sumWidth()}px`;
  };
  const freeze = (widths: number[]) => {
    heads.forEach((th, i) => (th.style.width = `${Math.max(widths[i] || 150, 40)}px`));
    table.style.tableLayout = 'fixed';
    table.classList.add('is-fixed');
    table.style.width = `${sumWidth()}px`;
  };
  applyHidden();
  const saved = load<number[]>(KEY_W);
  if (Array.isArray(saved) && saved.length === heads.length && saved.every((w) => Number.isFinite(w) && w >= 0)) freeze(saved);

  toggles().forEach((box) =>
    box.addEventListener('change', () => {
      const key = box.dataset.colToggle!;
      if (box.checked) hidden.delete(key);
      else hidden.add(key);
      localStorage.setItem(KEY_H, JSON.stringify([...hidden]));
      applyHidden();
    }),
  );
  document.getElementById('cols-reset')?.addEventListener('click', () => {
    localStorage.removeItem(KEY_W);
    localStorage.removeItem(KEY_H);
    location.reload();
  });

  heads.forEach((th) => {
    if (!th.dataset.col) return; // pole wyboru i przyciski mają stałą szerokość
    const grip = document.createElement('span');
    grip.className = 'col-grip';
    grip.title = 'Przeciągnij, aby zmienić szerokość. Dwuklik: domyślne szerokości.';
    th.appendChild(grip);
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      // Ukryte kolumny mają szerokość 0 w układzie, więc dostają rozsądną wartość na później.
      if (!table.classList.contains('is-fixed')) freeze(heads.map((h) => h.getBoundingClientRect().width));
      const startX = e.clientX;
      const startW = th.getBoundingClientRect().width;
      grip.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        th.style.width = `${Math.max(60, Math.round(startW + ev.clientX - startX))}px`;
        table.style.width = `${sumWidth()}px`;
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        localStorage.setItem(KEY_W, JSON.stringify(heads.map((h) => Math.round(parseFloat(h.style.width || '0')))));
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
    });
    grip.addEventListener('click', (e) => e.stopPropagation());
    grip.addEventListener('dblclick', () => {
      localStorage.removeItem(KEY_W);
      location.reload();
    });
  });
}

/** Filtry w nagłówku: zmiana listy wyboru z klasą „auto-submit” od razu wysyła formularz filtrów. */
export function initHeaderFilters(formId = 'filtry'): void {
  const form = document.getElementById(formId) as HTMLFormElement | null;
  if (!form) return;
  document.querySelectorAll<HTMLSelectElement>('select.auto-submit').forEach((sel) => sel.addEventListener('change', () => form.requestSubmit()));
}
