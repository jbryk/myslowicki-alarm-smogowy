import type { APIRoute } from 'astro';
import { createSession, destroySession, sameOrigin } from '../../../lib/panel/auth';
import { checkPassword, hashPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../../../lib/panel/haslo';
import {
  challengeCookie,
  challengesLimited,
  clearChallengeCookie,
  clientIp,
  consumePasswordToken,
  findLoginUser,
  isEmail,
  normEmail,
  padTo,
  passwordLimitKeys,
  passwordLimited,
  recordChallenge,
  recordFailure,
  resendCode,
  resetKey,
  resetLimited,
  sendCodeMail,
  sendPasswordLink,
  setChallengeCookie,
  setUserPassword,
  startChallenge,
  verifyCode,
} from '../../../lib/panel/logowanie';
import { ensureMigrated } from '../../../lib/wspolne/migracje';

// Logowanie do panelu (strony /admin/*):
//  action=password  – e-mail + hasło; poprawne hasło → kod na e-mail (strona /admin/kod/),
//  action=code      – 6-cyfrowy kod z e-maila → sesja,
//  action=resend    – nowy kod (max 3 na wyzwanie),
//  action=reset     – link do ustawienia hasła (zawsze ta sama odpowiedź),
//  action=setpassword – ustawienie nowego hasła z linku (zużywa link),
//  action=logout    – wylogowanie.
export const prerender = false;

const back = (path: string, query = '') => `${path}${query ? `?${query}` : ''}`;

// Token ustawiania hasła po błędzie formularza (ciasteczko zamiast adresu).
const RESET_COOKIE = 'mas_reset';
const RESET_PATH = '/admin/nowe-haslo';

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  if (!sameOrigin(request)) return new Response('Niedozwolone źródło żądania.', { status: 403 });
  const form = await request.formData();
  const action = String(form.get('action') ?? '');
  const ip = clientIp(request);
  const ua = request.headers.get('user-agent') ?? '';
  // Pierwsze logowanie po wdrożeniu: logowanie potrzebuje tabel z migracji (001), więc uzupełniamy je tutaj.
  if (action !== 'logout') await ensureMigrated();

  if (action === 'password') {
    const email = normEmail(form.get('email'));
    const password = String(form.get('password') ?? '');
    const keys = await passwordLimitKeys(email, ip);
    if (await passwordLimited(keys)) return redirect(back('/admin/', 'blad=limit'), 303);

    const user = isEmail(email) ? await findLoginUser(email) : null;
    // Zawsze liczymy hash (stały czas), a odpowiedź jest ta sama dla każdej nieudanej próby.
    // Zbyt długie hasło (ponad MAX_PASSWORD_LENGTH) to zawsze błąd – niezależnie od konta.
    const ok = password.length <= MAX_PASSWORD_LENGTH && (await checkPassword(password, user?.password_hash));
    if (!user || !ok) {
      await recordFailure([keys.email, keys.ip]);
      return redirect(back('/admin/', 'blad=dane'), 303);
    }
    // Poprawne hasło nie omija limitu kodów: liczba nowych wyzwań na e-mail jest ograniczona.
    if (await challengesLimited(email)) return redirect(back('/admin/', 'blad=limit'), 303);
    await recordChallenge(email);
    const started = await startChallenge(user, ip);
    setChallengeCookie(cookies, started.token);
    await sendCodeMail(user, started.code);
    return redirect('/admin/kod/', 303);
  }

  if (action === 'code') {
    const token = challengeCookie(cookies);
    if (!token) return redirect(back('/admin/', 'blad=sesja'), 303);
    const code = String(form.get('code') ?? '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(code)) return redirect(back('/admin/kod/', 'blad=kod'), 303);
    const result = await verifyCode(token, code);
    if (!result.ok) {
      if (result.reason === 'wrong') return redirect(back('/admin/kod/', 'blad=kod'), 303);
      clearChallengeCookie(cookies);
      return redirect(back('/admin/', result.reason === 'limit' ? 'blad=limit' : 'blad=sesja'), 303);
    }
    clearChallengeCookie(cookies);
    await createSession(result.user.id, cookies, ua);
    return redirect('/panel/', 303);
  }

  if (action === 'resend') {
    const token = challengeCookie(cookies);
    if (!token) return redirect(back('/admin/', 'blad=sesja'), 303);
    const result = await resendCode(token);
    if (!result.ok) {
      if (result.reason === 'limit') return redirect(back('/admin/kod/', 'blad=limit'), 303);
      clearChallengeCookie(cookies);
      return redirect(back('/admin/', 'blad=sesja'), 303);
    }
    await sendCodeMail(result.user, result.code);
    return redirect(back('/admin/kod/', 'wyslano=1'), 303);
  }

  if (action === 'reset') {
    const started = Date.now();
    const email = normEmail(form.get('email'));
    const key = await resetKey(ip);
    // Ta sama odpowiedź bez względu na to, czy adres jest w zespole i czy limit został przekroczony.
    // Czas też wyrównujemy (padTo): wysyłka maila trwa tylko dla istniejących kont.
    if (!(await resetLimited(ip))) {
      await recordFailure([key]);
      if (isEmail(email)) await sendPasswordLink(email);
    }
    await padTo(started, 1500);
    return redirect('/admin/haslo/?wyslano=1', 303);
  }

  if (action === 'setpassword') {
    const token = String(form.get('t') ?? '');
    const password = String(form.get('password') ?? '');
    const repeat = String(form.get('password2') ?? '');
    // Po błędzie token wraca do krótkiego ciasteczka (nie do adresu): adres nie trafia do historii i logów.
    const wrocZBledem = (blad: string) => {
      cookies.set(RESET_COOKIE, token, { path: RESET_PATH, httpOnly: true, secure: true, sameSite: 'strict', maxAge: 20 * 60 });
      return redirect(back('/admin/nowe-haslo/', `blad=${blad}`), 303);
    };
    if (password.length < MIN_PASSWORD_LENGTH) return wrocZBledem('krotkie');
    if (password.length > MAX_PASSWORD_LENGTH) return wrocZBledem('dlugie');
    if (password !== repeat) return wrocZBledem('rozne');
    const account = await consumePasswordToken(token);
    cookies.delete(RESET_COOKIE, { path: RESET_PATH });
    if (!account) return redirect('/admin/haslo/?blad=link', 303);
    await setUserPassword(account.id, await hashPassword(password));
    return redirect('/admin/?haslo=1', 303);
  }

  if (action === 'logout') {
    await destroySession(cookies);
    return redirect('/admin/', 303);
  }

  return new Response('Nieznana akcja.', { status: 400 });
};
