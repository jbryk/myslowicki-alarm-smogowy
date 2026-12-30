import { defineMiddleware } from 'astro:middleware';
import { env } from './lib/panel/db';

// Własna wersja ochrony Astro `security.checkOrigin` (wyłączonej w astro.config.mjs).
// Blokuje formularze POST z innych domen, z dwoma wyjątkami, które z definicji przychodzą z zewnątrz:
// - /api/wypis/<token>  – wypis jednym kliknięciem (RFC 8058) wysyłany przez serwery poczty,
// - /api/resend/webhook – zdarzenia Resend (podpis svix sprawdza sam endpoint).
const FORM_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];
const SAFE = ['GET', 'HEAD', 'OPTIONS'];
const EXEMPT = [/^\/api\/wypis\/[^/]+\/?$/, /^\/api\/resend\/webhook\/?$/];

// Panel i jego API bez bazy danych (brak DATABASE_URL) nie mogą działać. Strona publiczna działa dalej.
const PANEL = /^\/(panel|admin|api\/panel)(\/|$)/;

function brakBazy(path: string): Response {
  const komunikat = 'Panel jest chwilowo niedostępny: brakuje połączenia z bazą danych (zmienna DATABASE_URL w Vercel).';
  if (path.startsWith('/api/')) {
    return new Response(JSON.stringify({ error: komunikat }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  const html = `<!doctype html><html lang="pl"><head><meta charset="utf-8" /><meta name="robots" content="noindex, nofollow" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>Panel niedostępny · MAS</title></head>
<body style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;color:#14222e">
<h1 style="color:#10314F;font-size:1.5rem">Panel niedostępny</h1>
<p>${komunikat}</p>
<p>Administrator: dodaj zmienną <code>DATABASE_URL</code> w Vercel (Settings → Environment Variables) i wdróż stronę ponownie.
Strona publiczna działa bez zmian.</p>
<p><a href="/" style="color:#0F75BC">Wróć na stronę główną</a></p></body></html>`;
  return new Response(html, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  });
}

export const onRequest = defineMiddleware((ctx, next) => {
  const { request, url, isPrerendered } = ctx;
  if (PANEL.test(url.pathname) && !env('DATABASE_URL')) return brakBazy(url.pathname);
  if (isPrerendered || SAFE.includes(request.method)) return next();
  if (EXEMPT.some((re) => re.test(url.pathname))) return next();
  const sameOrigin = request.headers.get('origin') === url.origin;
  const type = request.headers.get('content-type');
  const forbidden = type ? FORM_TYPES.some((t) => type.toLowerCase().includes(t)) && !sameOrigin : !sameOrigin;
  if (forbidden) return new Response(`Cross-site ${request.method} form submissions are forbidden`, { status: 403 });
  return next();
});
