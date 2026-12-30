// Oczyszczanie treści kampanii: własna allowlista tagów i atrybutów (bez zależności npm).
// Dozwolone: p, br, strong, em, a[href^=https], ul, ol, li, h2, h3, img[src^=https][alt][width].
// Tagi spoza listy znikają, a ich tekst zostaje. Treść skryptów, stylów, iframe itd. jest usuwana razem z zawartością.

const VOID = new Set(['br', 'img']);
const ALLOWED = new Set(['p', 'br', 'strong', 'em', 'a', 'ul', 'ol', 'li', 'h2', 'h3', 'img']);
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template',
  'textarea', 'title', 'svg', 'math', 'select', 'button', 'form', 'head',
]);

// Pojedynczy tag otwierający lub zamykający; nazwa tagu i atrybuty w cudzysłowach albo bez.
const TAG_RE = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`=]+))?)*)\s*(\/?)>/;
const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g;
const HTTPS_URL_RE = /^https:\/\/[^\s"'<>]+$/i;

function escAttr(v: string): string {
  return v.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Atrybuty dozwolone dla danego tagu. Zwraca null, gdy tag trzeba pominąć (np. brak poprawnego adresu). */
function attrsFor(tag: string, raw: string): string | null {
  const found: Record<string, string> = {};
  for (const m of raw.matchAll(ATTR_RE)) {
    found[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  if (tag === 'a') {
    const href = (found.href ?? '').trim();
    if (!HTTPS_URL_RE.test(href)) return null;
    return ` href="${href}" rel="noopener noreferrer"`;
  }
  if (tag === 'img') {
    const src = (found.src ?? '').trim();
    if (!HTTPS_URL_RE.test(src)) return null;
    // Szerokość (px) zostaje tylko jako liczba 1–1200; obrazek nigdy nie wychodzi poza szerokość maila.
    const w = Number((found.width ?? '').trim());
    const width = Number.isInteger(w) && w >= 1 && w <= 1200 ? ` width="${w}"` : '';
    return ` src="${src}" alt="${escAttr(found.alt ?? '')}"${width} style="display:block;max-width:100%;height:auto;border:0" loading="lazy"`;
  }
  return '';
}

/** Czyści HTML z edytora do listy dozwolonych tagów. Zawsze zwraca poprawnie domknięty HTML. */
export function sanitizeHtml(input: unknown): string {
  const src = String(input ?? '').slice(0, 200_000);
  const lower = src.toLowerCase();
  const stack: string[] = [];
  let out = '';
  let i = 0;

  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      out += src.slice(i);
      break;
    }
    // Tekst między tagami nie zawiera „<”, więc można go przepisać bez zmian (encje zostają).
    out += src.slice(i, lt);
    i = lt;

    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }

    const m = TAG_RE.exec(src.slice(i, i + 4000));
    if (!m) {
      out += '&lt;';
      i += 1;
      continue;
    }
    i += m[0].length;
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();

    if (!closing && DROP_WITH_CONTENT.has(name)) {
      const close = lower.indexOf(`</${name}`, i);
      if (close < 0) {
        i = src.length;
      } else {
        const gt = src.indexOf('>', close);
        i = gt < 0 ? src.length : gt + 1;
      }
      continue;
    }
    if (!ALLOWED.has(name)) continue;

    if (closing) {
      if (VOID.has(name)) continue;
      const idx = stack.lastIndexOf(name);
      if (idx < 0) continue;
      while (stack.length > idx) out += `</${stack.pop()}>`;
      continue;
    }

    const attrs = attrsFor(name, m[3] ?? '');
    if (attrs === null) continue;
    out += `<${name}${attrs}>`;
    if (!VOID.has(name)) stack.push(name);
  }

  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}

/** Zwykły tekst z HTML (do wersji text/plain maila). */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h2|h3|li|ul|ol)>/gi, '\n')
    .replace(/<li>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
