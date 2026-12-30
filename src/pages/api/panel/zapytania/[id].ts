import type { APIRoute } from 'astro';
import { json, panelApi } from '../../../../lib/panel/auth';
import { one } from '../../../../lib/panel/db';
import { MIGRATION_HINT, isMissingTable } from '../../../../lib/wspolne/db-ready';
import { LIMIT_NOTATKI, UUID_RE, isInquiryStatus } from '../../../../lib/zapytania/model';
import { deleteInquiry, updateInquiry, type InquiryPatch } from '../../../../lib/zapytania/store';

// Zmiana statusu, właściciela i notatek zapytania. Usuwanie tylko administrator.
export const prerender = false;

const NOT_FOUND = 'Nie znaleziono zapytania.';

export const PATCH: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  const id = ctx.params.id ?? '';
  if (!UUID_RE.test(id)) return json({ error: NOT_FOUND }, 404);
  const p = await ctx.request.json().catch(() => null);
  if (!p || typeof p !== 'object') return json({ error: 'Nieprawidłowe dane.' }, 400);

  const patch: InquiryPatch = {};
  if ('status' in p) {
    if (!isInquiryStatus(p.status)) return json({ error: 'Nieznany status.' }, 400);
    patch.status = p.status;
  }
  if ('owner_id' in p) {
    if (p.owner_id === null || p.owner_id === '') {
      patch.ownerId = null;
    } else if (typeof p.owner_id === 'string' && UUID_RE.test(p.owner_id)) {
      const member = await one<{ id: string }>(`select id from users where id = $1 and active`, [p.owner_id]);
      if (!member) return json({ error: 'Nieznany członek zespołu.' }, 400);
      patch.ownerId = p.owner_id;
    } else {
      return json({ error: 'Nieznany członek zespołu.' }, 400);
    }
  }
  if ('internal_notes' in p) {
    if (typeof p.internal_notes !== 'string') return json({ error: 'Notatki muszą być tekstem.' }, 400);
    patch.internalNotes = p.internal_notes.slice(0, LIMIT_NOTATKI);
  }

  try {
    const found = await updateInquiry(id, patch);
    if (!found) return json({ error: NOT_FOUND }, 404);
    return json({ ok: true });
  } catch (err) {
    if (isMissingTable(err)) return json({ error: MIGRATION_HINT }, 503);
    throw err;
  }
};

export const DELETE: APIRoute = async (ctx) => {
  const auth = await panelApi(ctx);
  if ('error' in auth) return auth.error;
  if (auth.user.role !== 'admin') return json({ error: 'Usuwać zapytania może tylko administrator.' }, 403);
  const id = ctx.params.id ?? '';
  if (!UUID_RE.test(id)) return json({ error: NOT_FOUND }, 404);
  try {
    const removed = await deleteInquiry(id);
    if (!removed) return json({ error: NOT_FOUND }, 404);
    return json({ ok: true });
  } catch (err) {
    if (isMissingTable(err)) return json({ error: MIGRATION_HINT }, 503);
    throw err;
  }
};
