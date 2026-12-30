-- Klucz podpisu linków wypisu. Powstaje raz, losowo, i nie zależy od hasła do bazy ani od zmiennych w Vercel.
-- Zmienna UNSUB_SECRET (gdy ustawiona) ma pierwszeństwo.
create table if not exists app_secrets (
  name text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

insert into app_secrets (name, value)
values ('UNSUB_SECRET', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (name) do nothing;
