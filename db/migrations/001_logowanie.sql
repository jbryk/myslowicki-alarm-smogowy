-- 001: użytkownicy panelu, logowanie (e-mail + hasło, potem 6-cyfrowy kod z e-maila), sesje, limity prób.
-- Baza zaczyna się pusta: pierwszego administratora zakłada aplikacja ze zmiennej PANEL_ADMIN_EMAIL
-- (src/lib/wspolne/migracje.ts → bootstrapAdmin). Bez begin/commit: transakcję zapewnia runner.

-- Członkowie zespołu
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null default '',
  title text not null default '',
  phone text not null default '',
  role text not null default 'member' check (role in ('admin', 'member')),
  active boolean not null default true,
  password_hash text,                 -- scrypt (src/lib/panel/haslo.ts); null = hasło jeszcze nie ustawione
  password_set_at timestamptz,
  created_at timestamptz not null default now()
);

-- Jednorazowe linki do ustawienia hasła (w bazie tylko skrót tokenu)
create table if not exists login_tokens (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists login_tokens_user_idx on login_tokens (user_id, created_at);

-- Sesje panelu (ciasteczko httpOnly z losowym identyfikatorem; w bazie jego skrót)
create table if not exists sessions (
  id_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  user_agent text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists sessions_user_idx on sessions (user_id);

-- Wyzwanie 2FA: powstaje po poprawnym haśle. W ciasteczku trzymamy losowy token, w bazie tylko jego skrót.
create table if not exists login_challenges (
  id_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  resends int not null default 0,
  used_at timestamptz,
  ip_hash text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists login_challenges_user_idx on login_challenges (user_id, created_at);

-- Licznik nieudanych prób (klucz = skrót e-maila, IP albo innego limitu), do limitów czasowych.
create table if not exists login_failures (
  id bigserial primary key,
  key text not null,
  created_at timestamptz not null default now()
);
create index if not exists login_failures_key_idx on login_failures (key, created_at);
