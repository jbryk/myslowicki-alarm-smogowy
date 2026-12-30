-- 002: zapytania z formularza kontaktowego i limity zgłoszeń (antyspam).
-- Bez begin/commit: transakcję zapewnia runner (src/lib/wspolne/migracje.ts).

create table if not exists inquiries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null default 'nowe'
    check (status in ('nowe','w_toku','odpowiedziano','zamkniete','spam')),
  owner_id uuid references users(id) on delete set null,
  name text not null,
  company text,
  email text not null,
  phone text,
  topic text,
  message text not null,
  source_page text,
  consent_reply_at timestamptz not null,
  ip_hash text,
  mail_sent boolean not null default false,
  mail_error text,
  answered_at timestamptz,
  internal_notes text,
  attachment_name text,
  attachment_mime text,
  attachment_size integer,
  attachment_data bytea,
  constraint inquiries_email_lower_chk check (email = lower(email)),
  constraint inquiries_message_len_chk check (char_length(message) <= 10000),
  constraint inquiries_attach_chk check (
    (attachment_name is null and attachment_data is null and attachment_size is null)
    or (attachment_name is not null and attachment_data is not null
        and attachment_size between 1 and 4194304)
  )
);

create index if not exists inquiries_status_created_idx on inquiries (status, created_at desc);
create index if not exists inquiries_email_idx on inquiries (email);
create index if not exists inquiries_owner_idx on inquiries (owner_id);

-- Limity zgłoszeń: skróty (sha256 z solą), nigdy surowy IP ani e-mail
create table if not exists form_limits (
  id bigserial primary key,
  kind text not null check (kind in ('ip','email')),
  key text not null,
  created_at timestamptz not null default now()
);
create index if not exists form_limits_lookup_idx on form_limits (kind, key, created_at);
