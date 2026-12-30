import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { AstroCookies } from 'astro';
import { createLoginToken } from './auth';
import { one, q, randomToken, sha256, type User } from './db';
import { button, esc, sendMail } from './mail';
import { appSecret } from '../wspolne/secret';
import { SITE } from '../wysylki/nadawca';

// Logowanie do panelu: e-mail + hasło (src/lib/panel/haslo.ts), potem 6-cyfrowy kod z e-maila.
// W ciasteczku `ut_2fa` jest losowy token wyzwania; w bazie tylko jego skrót (login_challenges).

export const CHALLENGE_COOKIE = 'ut_2fa';
export const CHALLENGE_MINUTES = 10;
export const CHALLENGE_MAX_ATTEMPTS = 5;
export const CHALLENGE_MAX_RESENDS = 3;
const FAIL_WINDOW = '15 minutes';
const FAIL_MAX_EMAIL = 5;
const FAIL_MAX_IP = 20;
const RESET_MAX_IP = 10;
// Nowe wyzwania (kody) na e-mail – liczone także po poprawnym haśle, żeby znane hasło nie dawało
// nieograniczonej liczby prób zgadnięcia kodu (każde wyzwanie = 5 prób).
const CHALLENGES_MAX_EMAIL = 5;
// Błędne kody na konto w oknie 15 min (łącznie ze wszystkimi wyzwaniami tego konta).
const CODE_WRONG_MAX_USER = 10;

/** Adres klienta. Pierwszy element X-Forwarded-For podaje klient, więc go nie używamy. */
export const clientIp = (request: Request) => {
  const fromVercel = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  const chain = (request.headers.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return fromVercel || chain.at(-1) || 'unknown';
};

/** Wyrównuje czas odpowiedzi, żeby nie zdradzać, czy konto istnieje (wysyłka maila trwa tylko dla istniejących). */
export const padTo = (startedAt: number, ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms - (Date.now() - startedAt))));

export const normEmail = (raw: unknown) => String(raw ?? '').trim().toLowerCase().slice(0, 160);
export const isEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

// ---------- limity nieudanych prób (klucze to skróty – w bazie nie ma e-maili ani IP) ----------

async function failuresSince(key: string) {
  return (await one<{ n: number }>(
    `select count(*)::int as n from login_failures where key = $1 and created_at > now() - interval '${FAIL_WINDOW}'`,
    [key],
  ))?.n ?? 0;
}

export async function recordFailure(keys: string[]) {
  for (const key of keys) await q(`insert into login_failures (key) values ($1)`, [key]);
  // Porządek: wpisy starsze niż doba nie są już potrzebne.
  await q(`delete from login_failures where created_at < now() - interval '1 day'`);
}

/** Klucze limitów dla logowania hasłem: osobno na e-mail i na adres IP. */
export async function passwordLimitKeys(email: string, ip: string) {
  return { email: await sha256(`mail:${email}`), ip: await sha256(`ip:${ip}`) };
}

export async function passwordLimited(keys: { email: string; ip: string }) {
  if ((await failuresSince(keys.email)) >= FAIL_MAX_EMAIL) return true;
  return (await failuresSince(keys.ip)) >= FAIL_MAX_IP;
}

/** Limit żądań linku do hasła (tylko po IP, bez zdradzania czy konto istnieje). */
export async function resetLimited(ip: string) {
  return (await failuresSince(await sha256(`reset:${ip}`))) >= RESET_MAX_IP;
}

export const resetKey = async (ip: string) => sha256(`reset:${ip}`);

const challengeKey = (email: string) => sha256(`challenge:${email}`);

/** Czy na ten e-mail wystarczy już wyzwań w oknie 15 min (liczy też poprawne hasła). */
export async function challengesLimited(email: string) {
  return (await failuresSince(await challengeKey(email))) >= CHALLENGES_MAX_EMAIL;
}

/** Zapisuje nowe wyzwanie w liczniku limitu (po poprawnym haśle). */
export async function recordChallenge(email: string) {
  await recordFailure([await challengeKey(email)]);
}

// ---------- kod 2FA ----------

const idHashOf = (token: string) => sha256(token);

const codeHash = (challengeIdHash: string, code: string) =>
  createHmac('sha256', appSecret('LOGIN_CODE_SECRET')).update(`${challengeIdHash}:${code}`).digest('hex');

const newCode = () => randomInt(0, 1_000_000).toString().padStart(6, '0');

const sameHex = (a: string, b: string) => {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};

/** Tworzy wyzwanie po poprawnym haśle. Poprzednie wyzwania tego konta przestają działać. */
export async function startChallenge(user: Pick<User, 'id'>, ip: string) {
  await q(`update login_challenges set used_at = now() where user_id = $1 and used_at is null`, [user.id]);
  const token = randomToken(40);
  const idHash = await idHashOf(token);
  const code = newCode();
  await q(
    `insert into login_challenges (id_hash, user_id, code_hash, expires_at, ip_hash)
     values ($1, $2, $3, now() + ($4 || ' minutes')::interval, $5)`,
    [idHash, user.id, codeHash(idHash, code), String(CHALLENGE_MINUTES), await sha256(`ip:${ip}`)],
  );
  return { token, code };
}

export type CodeResult = { ok: true; user: User } | { ok: false; reason: 'wrong' | 'expired' | 'limit' };

/**
 * Sprawdza kod. Każda próba (także błędna) zużywa jeden z 5 dostępnych prób – rezerwacja jest atomowa,
 * więc równoległe zgadywanie nie omija limitu. Dodatkowo: max 10 błędnych kodów na konto w 15 min.
 */
export async function verifyCode(token: string, code: string): Promise<CodeResult> {
  const idHash = await idHashOf(token);
  const pending = await one<{ user_id: string }>(
    `select user_id from login_challenges where id_hash = $1 and used_at is null and expires_at > now()`,
    [idHash],
  );
  if (!pending) return { ok: false, reason: 'expired' };
  const wrongKey = await sha256(`code:${pending.user_id}`);
  if ((await failuresSince(wrongKey)) >= CODE_WRONG_MAX_USER) return { ok: false, reason: 'limit' };

  const row = await one<{ user_id: string; code_hash: string }>(
    `update login_challenges set attempts = attempts + 1
      where id_hash = $1 and used_at is null and expires_at > now() and attempts < $2
      returning user_id, code_hash`,
    [idHash, CHALLENGE_MAX_ATTEMPTS],
  );
  if (!row) return { ok: false, reason: 'expired' };
  if (!sameHex(codeHash(idHash, code), row.code_hash)) {
    await recordFailure([wrongKey]);
    return { ok: false, reason: 'wrong' };
  }
  const used = await one<{ user_id: string }>(
    `update login_challenges set used_at = now() where id_hash = $1 and used_at is null returning user_id`,
    [idHash],
  );
  if (!used) return { ok: false, reason: 'expired' };
  const user = await one<User>(`select id, email, name, title, phone, role, active from users where id = $1 and active`, [used.user_id]);
  return user ? { ok: true, user } : { ok: false, reason: 'expired' };
}

export type ResendResult = { ok: true; user: Pick<User, 'id' | 'email' | 'name'>; code: string } | { ok: false; reason: 'limit' | 'expired' };

/** Nowy kod w tym samym wyzwaniu (stary przestaje działać). Limit: 3 ponowienia; licznik prób się nie zeruje. */
export async function resendCode(token: string): Promise<ResendResult> {
  const idHash = await idHashOf(token);
  const state = await one<{ user_id: string; resends: number; attempts: number; valid: boolean }>(
    `select user_id, resends, attempts, (expires_at > now()) as valid from login_challenges
      where id_hash = $1 and used_at is null`,
    [idHash],
  );
  if (!state || !state.valid || state.attempts >= CHALLENGE_MAX_ATTEMPTS) return { ok: false, reason: 'expired' };
  if (state.resends >= CHALLENGE_MAX_RESENDS) return { ok: false, reason: 'limit' };
  const code = newCode();
  // Termin wyzwania się nie przedłuża (kod i ciasteczko żyją 10 min od poprawnego hasła).
  const updated = await one<{ user_id: string }>(
    `update login_challenges set code_hash = $2, resends = resends + 1
      where id_hash = $1 and used_at is null and resends < $3 and attempts < $4 and expires_at > now()
      returning user_id`,
    [idHash, codeHash(idHash, code), CHALLENGE_MAX_RESENDS, CHALLENGE_MAX_ATTEMPTS],
  );
  if (!updated) return { ok: false, reason: 'expired' };
  const user = await one<Pick<User, 'id' | 'email' | 'name'>>(`select id, email, name from users where id = $1 and active`, [updated.user_id]);
  return user ? { ok: true, user, code } : { ok: false, reason: 'expired' };
}

/** Wysyła kod e-mailem. Kod nie trafia do logów ani do adresu URL. */
export async function sendCodeMail(user: Pick<User, 'email' | 'name'>, code: string) {
  const hello = user.name ? ` ${esc(user.name.split(' ')[0])}` : '';
  return sendMail({
    to: user.email,
    subject: 'Kod logowania do panelu MAS',
    fromName: 'Mysłowicki Alarm Smogowy',
    html: `<p>Cześć${hello},</p><p>Twój kod logowania do panelu:</p>
<p style="font-size:30px;font-weight:bold;letter-spacing:8px;color:#12303c;margin:12px 0">${code}</p>
<p>Kod jest ważny ${CHALLENGE_MINUTES} minut. Nikomu go nie podawaj. Jeśli to nie Ty próbujesz się zalogować, zignoruj tę wiadomość.</p>`,
    text: `Kod logowania do panelu MAS: ${code} (ważny ${CHALLENGE_MINUTES} minut).`,
  });
}

export const challengeCookie = (cookies: AstroCookies) => cookies.get(CHALLENGE_COOKIE)?.value ?? '';

export function setChallengeCookie(cookies: AstroCookies, token: string) {
  cookies.set(CHALLENGE_COOKIE, token, {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: CHALLENGE_MINUTES * 60,
  });
}

export const clearChallengeCookie = (cookies: AstroCookies) => cookies.delete(CHALLENGE_COOKIE, { path: '/' });

// ---------- hasło: link do ustawienia / resetu ----------

/** Wysyła link do ustawienia hasła (20 min, jednorazowy). Zwraca true, gdy mail poszedł. */
export async function sendPasswordLink(email: string): Promise<boolean> {
  const created = await createLoginToken(email);
  if (!created) return false;
  // Adres zawsze z ustalonej strony (SITE), nie z nagłówków żądania: podszyta domena nie trafi do maila.
  const link = `${SITE}/admin/nowe-haslo/?t=${created.token}`;
  return sendMail({
    to: created.user.email,
    subject: 'Ustawienie hasła do panelu MAS',
    fromName: 'Mysłowicki Alarm Smogowy',
    html: `<p>Cześć${created.user.name ? ` ${esc(created.user.name.split(' ')[0])}` : ''},</p><p>kliknij, aby ustawić hasło do panelu. Link działa 20 minut i tylko raz.</p>${button(link, 'Ustaw hasło')}<p style="color:#66777e;font-size:13px">Jeśli to nie Ty prosiłeś(-aś) o zmianę hasła, zignoruj tę wiadomość.</p>`,
    text: `Ustaw hasło do panelu: ${link}`,
  });
}

/** Sprawdza link bez zużywania go (GET strony). */
export async function passwordTokenValid(token: string) {
  if (!token || token.length < 20) return false;
  return !!(await one(`select 1 from login_tokens where token_hash = $1 and used_at is null and expires_at > now()`, [
    await sha256(token),
  ]));
}

/** Zużywa link i zwraca id użytkownika (tylko dla aktywnego konta). */
export async function consumePasswordToken(token: string) {
  if (!token || token.length < 20) return null;
  const row = await one<{ user_id: string }>(
    `update login_tokens set used_at = now()
      where token_hash = $1 and used_at is null and expires_at > now()
      returning user_id`,
    [await sha256(token)],
  );
  if (!row) return null;
  return one<{ id: string }>(`select id from users where id = $1 and active`, [row.user_id]);
}

/** Ustawia hasło i unieważnia wszystkie sesje, wyzwania i linki tego konta. */
export async function setUserPassword(userId: string, passwordHash: string) {
  await q(`update users set password_hash = $2, password_set_at = now() where id = $1`, [userId, passwordHash]);
  await q(`delete from sessions where user_id = $1`, [userId]);
  await q(`delete from login_challenges where user_id = $1`, [userId]);
  await q(`update login_tokens set used_at = now() where user_id = $1 and used_at is null`, [userId]);
}

/** Pobiera konto z hasłem do logowania (tylko aktywne). */
export async function findLoginUser(email: string) {
  return one<User & { password_hash: string | null }>(
    `select id, email, name, title, phone, role, active, password_hash from users where lower(email) = lower($1) and active`,
    [email],
  );
}
