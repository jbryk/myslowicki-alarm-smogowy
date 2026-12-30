import type { AstroCookies } from 'astro';
import { one, q, randomToken, sha256, type User } from './db';

// Sesje panelu: losowy identyfikator w ciasteczku httpOnly; w bazie tylko jego skrót. Logowanie hasłem i kodem: logowanie.ts.

export const SESSION_COOKIE = 'ut_panel';
const SESSION_DAYS = 30;
const LOGIN_TOKEN_MINUTES = 20;

export async function getUser(cookies: AstroCookies): Promise<User | null> {
  const raw = cookies.get(SESSION_COOKIE)?.value;
  if (!raw || raw.length < 20) return null;
  return one<User>(
    `select u.id, u.email, u.name, u.title, u.phone, u.role, u.active
       from sessions s join users u on u.id = s.user_id
      where s.id_hash = $1 and s.expires_at > now() and u.active`,
    [await sha256(raw)],
  );
}

export async function createLoginToken(email: string) {
  const user = await one<User>(`select * from users where lower(email) = lower($1) and active`, [email.trim()]);
  if (!user) return null;
  // Limit: 5 linków na godzinę na osobę.
  const recent = await one<{ n: number }>(
    `select count(*)::int as n from login_tokens where user_id = $1 and created_at > now() - interval '1 hour'`,
    [user.id],
  );
  if ((recent?.n ?? 0) >= 5) return null;
  const token = randomToken(40);
  await q(`insert into login_tokens (token_hash, user_id, expires_at) values ($1, $2, now() + ($3 || ' minutes')::interval)`, [
    await sha256(token),
    user.id,
    String(LOGIN_TOKEN_MINUTES),
  ]);
  return { user, token };
}

/** Zakłada sesję panelu (ciasteczko httpOnly). Wywoływane dopiero po pełnym logowaniu (hasło + kod). */
export async function createSession(userId: string, cookies: AstroCookies, userAgent: string) {
  const sid = randomToken(48);
  await q(
    `insert into sessions (id_hash, user_id, expires_at, user_agent) values ($1, $2, now() + ($3 || ' days')::interval, $4)`,
    [await sha256(sid), userId, String(SESSION_DAYS), userAgent.slice(0, 300)],
  );
  cookies.set(SESSION_COOKIE, sid, {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: SESSION_DAYS * 86400,
  });
}

export async function destroySession(cookies: AstroCookies) {
  const raw = cookies.get(SESSION_COOKIE)?.value;
  if (raw) await q(`delete from sessions where id_hash = $1`, [await sha256(raw)]);
  cookies.delete(SESSION_COOKIE, { path: '/' });
}

/** Ochrona API panelu przed żądaniami z obcych stron (CSRF). */
export function sameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

export const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });

// Jawny typ (nie wnioskowany z literałów): inaczej TS dokłada `error?: undefined` do obu gałęzi
// i `'error' in auth` nie zawęża typu, przez co handlery APIRoute zwracają Response | undefined.
export type PanelAuth = { readonly user: User } | { readonly error: Response };

/** Wspólny wstęp dla API panelu: sprawdza pochodzenie i sesję. */
export async function panelApi(ctx: { request: Request; cookies: AstroCookies }): Promise<PanelAuth> {
  if (!sameOrigin(ctx.request)) return { error: json({ error: 'Niedozwolone źródło żądania.' }, 403) };
  const user = await getUser(ctx.cookies);
  if (!user) return { error: json({ error: 'Sesja wygasła – zaloguj się ponownie.' }, 401) };
  return { user };
}
