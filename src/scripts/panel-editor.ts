// Prosty edytor treści wysyłki: przyciski zamiast pisania HTML. Wynik trafia do ukrytego pola tekstowego.
// Zostają tylko tagi dozwolone w src/lib/wysylki/sanitize.ts (serwer i tak czyści treść jeszcze raz).
//
// Wymagany HTML: komponent EdytorTresci.astro.

const RENAME: Record<string, string> = { b: 'strong', strong: 'strong', i: 'em', em: 'em', h1: 'h2', h2: 'h2', h3: 'h3', h4: 'h3', h5: 'h3', h6: 'h3', ul: 'ul', ol: 'ol', li: 'li' };
const BLOCKS = new Set(['P', 'DIV', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'TBODY', 'THEAD', 'TR', 'BLOCKQUOTE', 'SECTION', 'ARTICLE']);
const SKIP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'TEMPLATE', 'TITLE', 'HEAD', 'META', 'LINK']);
const BLOCK_SELECTOR = [...BLOCKS].join(',').toLowerCase();
/** Kontener: zawiera bloki, więc sam znika, a zostaje jego zawartość (np. <b> wokół całego tekstu z Google Docs). */
const isWrapper = (el: Element) => !/^(UL|OL|LI|A)$/.test(el.tagName) && el.querySelector(BLOCK_SELECTOR) !== null;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const isHttps = (u: string) => /^https:\/\/[^\s"'<>]+$/i.test(u);

function walk(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return esc((node.textContent ?? '').replace(/\u00a0/g, ' '));
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as HTMLElement;
  if (SKIP.has(el.tagName.toUpperCase())) return '';
  if (isWrapper(el)) return cleanHtml(el);
  const tag = el.tagName.toLowerCase();
  if (tag === 'br') return '<br>';
  if (tag === 'img') {
    const src = el.getAttribute('src') ?? '';
    const width = /^\d{1,4}$/.test(el.getAttribute('width') ?? '') ? ` width="${el.getAttribute('width')}"` : '';
    return isHttps(src) ? `<img src="${esc(src)}" alt="${esc(el.getAttribute('alt') ?? '')}"${width}>` : '';
  }
  const inner = [...el.childNodes].map(walk).join('');
  if (tag === 'a') {
    const href = el.getAttribute('href') ?? '';
    return isHttps(href) && inner ? `<a href="${esc(href)}">${inner}</a>` : inner;
  }
  // Google Docs i Word zapisują zwykły tekst także jako <b style="font-weight:normal">.
  if (tag === 'b' && /^(normal|400)$/.test(el.style.fontWeight)) return inner;
  if (tag === 'td' || tag === 'th') return `${inner} `;
  if (RENAME[tag]) return inner.trim() ? `<${RENAME[tag]}>${inner}</${RENAME[tag]}>` : inner;
  if (BLOCKS.has(el.tagName)) {
    return inner.replace(/<br>/g, '').trim() ? `<p>${inner.trim()}</p>` : '';
  }
  return inner;
}

/** HTML z dozwolonych tagów. Luźny tekst na najwyższym poziomie dostaje akapit. */
export function cleanHtml(root: Node): string {
  let out = '';
  let inline = '';
  const flush = () => {
    if (inline.replace(/<br>/g, '').trim()) out += `<p>${inline.trim()}</p>\n`;
    inline = '';
  };
  root.childNodes.forEach((n) => {
    if (n.nodeType === Node.ELEMENT_NODE && (BLOCKS.has((n as Element).tagName) || isWrapper(n as Element))) {
      flush();
      const html = walk(n);
      if (html.trim()) out += `${html}\n`;
    } else inline += walk(n);
  });
  flush();
  return out.trim();
}

export interface Editor {
  value: () => string;
}

export function initEditor(rootId: string): Editor | null {
  const root = document.getElementById(rootId);
  if (!root) return null;
  const area = root.querySelector('[data-ed="tekst"]') as HTMLElement;
  const source = root.querySelector('[data-ed="zrodlo"]') as HTMLTextAreaElement;
  const toggle = root.querySelector('[data-cmd="html"]') as HTMLButtonElement;
  let htmlMode = false;
  try {
    document.execCommand('defaultParagraphSeparator', false, 'p');
    document.execCommand('styleWithCSS', false, 'false');
  } catch { /* starsza przeglądarka: porządkuje to cleanHtml */ }

  const changed = () => source.dispatchEvent(new Event('input', { bubbles: true }));
  const sync = () => {
    if (!htmlMode) source.value = cleanHtml(area);
  };
  const insert = (html: string) => {
    area.focus();
    document.execCommand('insertHTML', false, html);
  };
  const askUrl = (what: string): string | null => {
    const raw = prompt(`${what} (adres zaczyna się od https://):`, 'https://')?.trim();
    if (!raw || raw === 'https://') return null;
    const url = /^https?:\/\//i.test(raw) ? raw.replace(/^http:/i, 'https:') : `https://${raw}`;
    if (isHttps(url)) return url;
    alert('To nie jest poprawny adres https.');
    return null;
  };

  area.addEventListener('input', () => {
    sync();
    changed();
  });
  // Wklejony tekst (Word, Gmail, strona) dostaje tylko dozwolone tagi, bez stylów.
  area.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    if (!data) return;
    e.preventDefault();
    const html = data.getData('text/html');
    if (html) return insert(cleanHtml(new DOMParser().parseFromString(html, 'text/html').body));
    const text = data.getData('text/plain').replace(/\r/g, '');
    insert(text.includes('\n') ? text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('') : esc(text));
  });
  area.addEventListener('drop', (e) => e.preventDefault());

  root.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((btn) => {
    // Bez tego klik zabiera zaznaczenie z edytora.
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      const cmd = btn.dataset.cmd as string;
      if (cmd === 'html') {
        sync();
        htmlMode = !htmlMode;
        if (!htmlMode) {
          // DOMParser nie uruchamia skryptów ani obrazków, dopiero oczyszczony HTML trafia na stronę.
          area.innerHTML = cleanHtml(new DOMParser().parseFromString(source.value, 'text/html').body);
          sync();
        }
        area.hidden = htmlMode;
        source.hidden = !htmlMode;
        toggle.textContent = htmlMode ? 'Wróć do edytora' : 'HTML';
        root.querySelectorAll<HTMLButtonElement>('[data-cmd]:not([data-cmd="html"])').forEach((b) => (b.disabled = htmlMode));
        return;
      }
      area.focus();
      if (cmd === 'h2' || cmd === 'p') document.execCommand('formatBlock', false, cmd);
      else if (cmd === 'link') {
        const sel = getSelection();
        const range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
        const url = askUrl('Adres linku');
        if (url) {
          area.focus();
          if (range && sel) {
            sel.removeAllRanges();
            sel.addRange(range);
          }
          if (!range || range.collapsed) insert(`<a href="${esc(url)}">${esc(url)}</a>`);
          else document.execCommand('createLink', false, url);
        }
      } else if (cmd === 'img') {
        const url = askUrl('Adres zdjęcia');
        if (url) {
          const alt = prompt('Krótki opis zdjęcia (zobaczą go osoby z wyłączonymi obrazkami):', '') ?? '';
          insert(`<img src="${esc(url)}" alt="${esc(alt)}">`);
        }
      } else if (cmd === 'imie') insert('{{imie|Szanowni Państwo}}');
      else if (cmd === 'firma') insert('{{firma}}');
      else document.execCommand(cmd, false);
      sync();
      changed();
    });
  });
  sync();
  return {
    value: () => {
      sync();
      return source.value;
    },
  };
}
