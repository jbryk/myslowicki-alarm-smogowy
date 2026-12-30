import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { importContacts } from '../../../../lib/kontakty/store';
import { isImportSource } from '../../../../lib/kontakty/model';
import { MAX_IMPORT_CHARS, parseImport } from '../../../../lib/kontakty/parse';
import { clampText } from '../../../../lib/wspolne/normalize';

// Import kontaktów z panelu (tylko administrator). action: „podglad” nie zapisuje, „zapisz” zapisuje.
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const { user } = auth;
  if (user.role !== 'admin') return json({ error: 'Import mogą zrobić tylko administratorzy.' }, 403);

  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);
  const commit = p.action === 'zapisz';
  if (!commit && p.action !== 'podglad') return json({ error: 'Nieznana operacja.' }, 400);

  const text = typeof p.text === 'string' ? p.text : '';
  if (!text.trim()) return json({ error: 'Wklej plik albo wybierz plik do importu.' }, 400);
  if (text.length > MAX_IMPORT_CHARS) return json({ error: 'Plik jest za duży (maks. 4 MB).' }, 413);
  if (!isImportSource(p.source)) return json({ error: 'Wybierz źródło importu.' }, 400);

  const declaredConsent = p.declaredConsent === true;
  const consentSource = clampText(p.consentSource, 200);
  if (declaredConsent && !consentSource) {
    return json({ error: 'Przy zgodzie podaj źródło zgody, np. „zgoda na piśmie z 2026-12-20”.' }, 400);
  }

  const parsed = parseImport(text);
  if (parsed.fatal) return json({ error: parsed.fatal }, 400);
  if (!parsed.rows.length && !parsed.invalid) return json({ error: 'Nie znaleziono żadnych kontaktów w pliku.' }, 400);

  const result = await importContacts(
    parsed.rows,
    {
      fileName: clampText(p.fileName, 200),
      source: p.source,
      declaredConsent,
      consentSource,
      invalid: parsed.invalid,
      records: parsed.records,
    },
    user.id,
    { commit },
  );
  return json({ ok: true, format: parsed.format, errors: parsed.errors, result });
};
