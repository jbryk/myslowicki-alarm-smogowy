import { env } from '../panel/db';

// Zapis treści strony do repozytorium GitHub (bez zewnętrznego CMS): każda zmiana to commit na main,
// po którym Vercel sam buduje i publikuje stronę (ok. 1–2 min).
// Wymaga zmiennej GITHUB_CONTENT_TOKEN (token „fine-grained” dla repozytorium jbryk/myslowicki-alarm-smogowy,
// uprawnienia: Contents – read/write, Commit statuses – read).
export const REPO = 'jbryk/myslowicki-alarm-smogowy';
// Treści zawsze na gałęzi main (tam Vercel buduje stronę).
const BRANCH = 'main';
const API = 'https://api.github.com';

// Autor commitów z panelu: jedno stałe konto MAS (Vercel i historia repo widzą zawsze tego samego autora).
// Kto zapisał zmianę, jest w treści commita (pole „zapisał”).
export const COMMIT_AUTHOR = { name: 'Jerzy Bryk', email: 'myslowicki.smog@gmail.com' };

export const hasToken = () => Boolean(env('GITHUB_CONTENT_TOKEN'));

export class GitHubError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function gh<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const token = env('GITHUB_CONTENT_TOKEN');
  if (!token) throw new GitHubError('Brak tokena GitHub (GITHUB_CONTENT_TOKEN). Dodaj go w ustawieniach Vercel.', 503);
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'mas-panel',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (res.status === 404) throw new GitHubError('Nie znaleziono pliku w repozytorium.', 404);
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 401) throw new GitHubError('Token GitHub jest nieprawidłowy lub wygasł. Wygeneruj nowy i zapisz go w Vercel.', 401);
    throw new GitHubError(`GitHub ${res.status}: ${text.slice(0, 300)}`, res.status);
  }
  return (res.status === 204 ? null : await res.json()) as T;
}

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

const b64decode = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), (c) => c.charCodeAt(0)));

/** Plik tekstowy z main (najnowsza wersja, także po zmianach zrobionych poza panelem). */
export async function readFile(path: string) {
  try {
    const f = await gh<{ content: string; sha: string }>(`/repos/${REPO}/contents/${encodePath(path)}?ref=${BRANCH}`);
    return { text: b64decode(f.content), sha: f.sha };
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
}

/** Lista plików w katalogu (pusta, gdy katalogu nie ma). */
export async function listDir(path: string): Promise<{ name: string; path: string; type: string; sha: string }[]> {
  try {
    return await gh(`/repos/${REPO}/contents/${encodePath(path)}?ref=${BRANCH}`);
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return [];
    throw e;
  }
}

/** Wysłanie pliku binarnego (zdjęcia) jako blob; dołączany do commita. */
export async function createBlob(base64: string) {
  const r = await gh<{ sha: string }>(`/repos/${REPO}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: base64, encoding: 'base64' }) });
  return r.sha;
}

export interface Change {
  path: string;
  /** treść tekstowa (UTF-8) */
  content?: string;
  /** gotowy blob (zdjęcie) */
  sha?: string;
  delete?: boolean;
}

/** Jeden commit z wieloma plikami (Git Data API). Przy kolizji z nowszym commitem ponawia próbę. */
export async function commit(message: string, changes: Change[]) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ref = await gh<{ object: { sha: string } }>(`/repos/${REPO}/git/ref/heads/${BRANCH}`);
    const parent = await gh<{ tree: { sha: string } }>(`/repos/${REPO}/git/commits/${ref.object.sha}`);
    const tree = await gh<{ sha: string }>(`/repos/${REPO}/git/trees`, {
      method: 'POST',
      body: JSON.stringify({
        base_tree: parent.tree.sha,
        tree: changes.map((c) =>
          c.delete
            ? { path: c.path, mode: '100644', type: 'blob', sha: null }
            : c.sha
              ? { path: c.path, mode: '100644', type: 'blob', sha: c.sha }
              : { path: c.path, mode: '100644', type: 'blob', content: c.content ?? '' },
        ),
      }),
    });
    const created = await gh<{ sha: string }>(`/repos/${REPO}/git/commits`, {
      method: 'POST',
      body: JSON.stringify({ message, tree: tree.sha, parents: [ref.object.sha], author: { ...COMMIT_AUTHOR, date: new Date().toISOString() } }),
    });
    try {
      await gh(`/repos/${REPO}/git/refs/heads/${BRANCH}`, { method: 'PATCH', body: JSON.stringify({ sha: created.sha, force: false }) });
      return created.sha;
    } catch (e) {
      // ktoś w międzyczasie zapisał inną zmianę na main: ponawiamy na nowszej wersji
      if (e instanceof GitHubError && e.status === 422 && attempt < 2) continue;
      throw e;
    }
  }
  throw new GitHubError('Nie udało się zapisać zmian. Spróbuj ponownie.', 409);
}
