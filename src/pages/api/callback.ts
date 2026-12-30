import type { APIRoute } from 'astro';

// GitHub OAuth – odbiór kodu i przekazanie tokenu do zapasowego edytora /cms/ (Sveltia CMS). Adres: /api/callback.
export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
  const clientId = process.env.OAUTH_GITHUB_CLIENT_ID;
  const clientSecret = process.env.OAUTH_GITHUB_CLIENT_SECRET;
  const code = url.searchParams.get('code');

  const html = (status: 'success' | 'error', payload: unknown) => {
    const msg = `authorization:github:${status}:${JSON.stringify(payload)}`;
    return new Response(
      `<!doctype html><html><body>
<script>
  (function () {
    function receive(e) {
      window.opener && window.opener.postMessage(${JSON.stringify(msg)}, e.origin);
      window.removeEventListener('message', receive, false);
    }
    window.addEventListener('message', receive, false);
    window.opener && window.opener.postMessage('authorizing:github', '*');
  })();
</script>
<p>Logowanie zakończone. Możesz zamknąć to okno.</p>
</body></html>`,
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  };

  if (!clientId || !clientSecret) {
    return html('error', { message: 'Brak konfiguracji OAuth (CLIENT_ID/SECRET).' });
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
    return html('error', data);
  } catch (e) {
    return html('error', { message: String(e) });
  }
};
