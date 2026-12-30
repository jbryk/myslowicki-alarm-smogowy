import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/panel/auth';
import { sendTest } from '../../../../../lib/wysylki/campaign';
import { adminApi, errorResponse, requireUuid } from '../../../../../lib/wysylki/guard';

// Test na adres zalogowanego administratora. Nic nie zmienia w bazie.
export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const auth = await adminApi(ctx);
  if ('error' in auth) return auth.error;
  try {
    const id = requireUuid(ctx.params.id);
    await sendTest(id, auth.user.email);
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
};
