import type { APIRoute } from 'astro';

// GitHub OAuth – start logowania dla zapasowego edytora /cms/ (Sveltia CMS). Adres bez zmian: /api/auth.
// Losowy state zapisujemy w cookie i sprawdzamy w /api/callback (ochrona przed podszyciem się pod logowanie).
export const prerender = false;

export const GET: APIRoute = ({ request }) => {
  const clientId = process.env.OAUTH_GITHUB_CLIENT_ID;
  if (!clientId) {
    return new Response('Brak OAUTH_GITHUB_CLIENT_ID w zmiennych środowiskowych.', {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const redirectUri = `https://${host}/api/callback`;
  const state = crypto.randomUUID();
  const url =
    'https://github.com/login/oauth/authorize' +
    `?client_id=${encodeURIComponent(clientId)}` +
    '&scope=repo' +
    `&state=${encodeURIComponent(state)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}`;
  return new Response(null, {
    status: 302,
    headers: {
      Location: url,
      'Set-Cookie': `mas_oauth_state=${state}; Path=/api/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
    },
  });
};
