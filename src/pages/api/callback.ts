import type { APIRoute } from 'astro';

// GitHub OAuth – odbiór kodu i przekazanie tokenu do zapasowego edytora /cms/ (Sveltia CMS). Adres: /api/callback.
// Token wysyłamy tylko do okna z tej samej domeny (strona /cms/). Obca strona-rodzic nie dostaje nic.
export const prerender = false;

// Wartość state z /api/auth (cookie). Bez zgodnego state nie ma tokenu.
const STATE_COOKIE = 'mas_oauth_state';

const escJs = (s: string) => s.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

export const GET: APIRoute = async ({ url, request }) => {
  const clientId = process.env.OAUTH_GITHUB_CLIENT_ID;
  const clientSecret = process.env.OAUTH_GITHUB_CLIENT_SECRET;
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state') ?? '';
  const cookieState = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${STATE_COOKIE}=`))
    ?.slice(STATE_COOKIE.length + 1);

  const html = (status: 'success' | 'error', payload: unknown) => {
    const msg = `authorization:github:${status}:${JSON.stringify(payload)}`;
    return new Response(
      `<!doctype html><html><body>
<script>
  (function () {
    var origin = window.location.origin;
    function receive(e) {
      // Tylko nasz własny edytor (ta sama domena) dostaje token.
      if (e.origin !== origin) return;
      window.opener && window.opener.postMessage(${escJs(JSON.stringify(msg))}, origin);
      window.removeEventListener('message', receive, false);
    }
    window.addEventListener('message', receive, false);
    window.opener && window.opener.postMessage('authorizing:github', origin);
  })();
</script>
<p>Logowanie zakończone. Możesz zamknąć to okno.</p>
</body></html>`,
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': `${STATE_COOKIE}=; Path=/api/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } },
    );
  };

  if (!cookieState || state !== cookieState) {
    return html('error', { message: 'Nieprawidłowy parametr state. Spróbuj zalogować się ponownie.' });
  }
  if (!clientId || !clientSecret) {
    return html('error', { message: 'Brak konfiguracji OAuth (CLIENT_ID/SECRET).' });
  }
  if (!code) {
    return html('error', { message: 'Brak kodu autoryzacji.' });
  }
  try {
    const r = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    });
    const data = await r.json();
    if (data.access_token) {
      return html('success', { token: data.access_token, provider: 'github' });
    }
    return html('error', { error: data.error, error_description: data.error_description });
  } catch (e) {
    return html('error', { message: String(e) });
  }
};
