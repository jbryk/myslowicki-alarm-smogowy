import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { exportContacts, parseContactFilter, resolveTargets } from '../../../../lib/kontakty/store';
import { CATEGORY_LABELS, type Contact } from '../../../../lib/kontakty/model';

// Eksport kontaktów do CSV (tylko administrator). Body: { ids } albo { filter } (pusty filtr = cała baza).
// Średnik i BOM, żeby polski Excel otworzył plik bez importu. Ten sam plik da się wczytać z powrotem w Imporcie.
export const prerender = false;

const COLUMNS: [string, (c: Contact) => string | null][] = [
  ['email', (c) => c.email],
  ['nazwa', (c) => c.name],
  ['firma', (c) => c.company],
  ['stanowisko', (c) => c.position],
  ['telefon', (c) => c.phone],
  ['miasto', (c) => c.city],
  ['etykiety', (c) => c.tags.join('|')],
  ['kategoria', (c) => CATEGORY_LABELS[c.category]],
  ['zgoda', (c) => (c.consent_marketing ? 'tak' : 'nie')],
  ['stan', (c) => (c.unsubscribed_at ? 'wypisany' : c.suppressed_reason ? `zablokowany (${c.suppressed_reason})` : '')],
  ['notatka', (c) => c.notes],
  ['dodano', (c) => c.created_at.slice(0, 10)],
];

/** Pole CSV. Tekst od =, +, -, @ Excel uznałby za formułę, więc dostaje apostrof (poza zwykłym numerem telefonu). */
function cell(v: string | null): string {
  let s = v ?? '';
  if (/^[=+\-@\t\r]/.test(s) && !/^\+?[\d\s()-]+$/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  if (auth.user.role !== 'admin') return json({ error: 'Eksport może zrobić tylko administrator.' }, 403);
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);

  let rows: Contact[];
  if (Array.isArray(p.ids)) {
    const target = await resolveTargets({ ids: p.ids });
    if ('error' in target) return json({ error: target.error }, 400);
    rows = await exportContacts(target);
  } else {
    rows = await exportContacts({ filter: parseContactFilter(p.filter) });
  }
  const lines = [COLUMNS.map(([h]) => h).join(';'), ...rows.map((c) => COLUMNS.map(([, get]) => cell(get(c))).join(';'))];
  return new Response(`\uFEFF${lines.join('\r\n')}\r\n`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="kontakty-mas.csv"',
      'Cache-Control': 'no-store',
    },
  });
};
