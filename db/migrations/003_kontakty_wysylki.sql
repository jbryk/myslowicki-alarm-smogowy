-- 003: baza kontaktów (kategorie, weryfikacja), zgody, listy, kampanie mailowe, partie, zdarzenia Resend.
-- Bez begin/commit: transakcję zapewnia runner (src/lib/wspolne/migracje.ts).
-- Kategorie kontaktów MAS: nieprzypisany, media, urzad, instytucja, szkola, rada_dzielnicy, partner,
-- mieszkaniec, prywatny, do_usuniecia. Hamulec odbić: campaigns.brake_since (null = od początku kampanii).

create table if not exists contacts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  email text not null,
  name text,
  company text,
  phone text,
  position text,
  city text,
  notes text,
  tags text[] not null default '{}',
  source text not null
    check (source in ('google','google_inne','crm','csv','vcard','formularz','reczne')),
  source_detail text,
  category text not null default 'nieprzypisany' check (category in (
    'nieprzypisany','media','urzad','instytucja','szkola','rada_dzielnicy',
    'partner','mieszkaniec','prywatny','do_usuniecia')),
  category_auto text check (category_auto is null or category_auto in (
    'nieprzypisany','media','urzad','instytucja','szkola','rada_dzielnicy',
    'partner','mieszkaniec','prywatny','do_usuniecia')),
  verified_at timestamptz,
  verified_by uuid references users(id) on delete set null,
  consent_marketing boolean not null default false,
  consent_at timestamptz,
  consent_source text,
  unsubscribed_at timestamptz,
  suppressed_reason text check (suppressed_reason in ('odbicie','skarga')),
  suppressed_at timestamptz,
  constraint contacts_email_lower_chk check (email = lower(email)),
  constraint contacts_consent_chk check (
    not consent_marketing or (consent_at is not null and consent_source is not null)
  )
);
create unique index if not exists contacts_email_uq on contacts (email);
create index if not exists contacts_tags_gin on contacts using gin (tags);
create index if not exists contacts_marketing_idx on contacts (consent_marketing)
  where consent_marketing;
create index if not exists contacts_category_idx on contacts (category);
create index if not exists contacts_source_idx on contacts (source);

-- Zapisane listy kontaktów (używane też jako filtr i do wyboru odbiorców kampanii)
create table if not exists contact_lists (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now(),
  created_by uuid references users(id) on delete set null
);

create table if not exists contact_list_members (
  list_id uuid not null references contact_lists(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (list_id, contact_id)
);
create index if not exists contact_list_members_contact_idx on contact_list_members (contact_id);

-- Rejestr zgód i zdarzeń (tylko dopisywany, bez UPDATE i DELETE w kodzie)
create table if not exists consent_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  email text not null,
  contact_id uuid references contacts(id) on delete set null,
  event text not null check (event in (
    'zgoda','wypis','odbicie_twarde','skarga',
    'reczne_wlaczenie','reczne_wylaczenie','import')),
  source text,
  actor_id uuid references users(id) on delete set null,
  detail text
);
create index if not exists consent_log_email_idx on consent_log (email, at desc);

create table if not exists contact_imports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid references users(id) on delete set null,
  file_name text,
  source text not null check (source in ('google','google_inne','crm','csv','vcard')),
  declared_consent boolean not null default false,
  consent_source text,
  rows_total integer not null default 0,
  rows_new integer not null default 0,
  rows_updated integer not null default 0,
  rows_invalid integer not null default 0,
  rows_suppressed integer not null default 0,
  constraint contact_imports_consent_chk check (
    not declared_consent or consent_source is not null)
);

create table if not exists campaigns (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references users(id) on delete set null,
  name text not null,
  subject text not null,
  body_html text not null,
  reply_to text,
  daily_limit integer not null default 250 check (daily_limit between 1 and 20000),
  status text not null default 'szkic' check (status in (
    'szkic','potwierdzona','wysylana','wstrzymana','zakonczona','anulowana')),
  content_hash text,
  confirmed_at timestamptz,
  confirmed_by uuid references users(id) on delete set null,
  recipients_total integer not null default 0,
  lock_until timestamptz,
  stop_reason text,
  finished_at timestamptz,
  brake_since timestamptz
);
create index if not exists campaigns_status_idx on campaigns (status, created_at desc);

-- Wybór odbiorców kampanii (zapisywany od razu w kroku „Odbiorcy”)
create table if not exists campaign_selection (
  campaign_id uuid not null references campaigns(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  primary key (campaign_id, contact_id)
);
create index if not exists campaign_selection_contact_idx on campaign_selection (contact_id);

-- Partia = jedno wywołanie POST /emails/batch. Jej id idzie jako Idempotency-Key.
create table if not exists campaign_batches (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references campaigns(id) on delete cascade,
  status text not null default 'zlecona' check (status in ('zlecona','wyslana','blad')),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists campaign_batches_status_idx on campaign_batches (campaign_id, status);

-- Zamrożona lista odbiorców kampanii (snapshot przy potwierdzeniu)
create table if not exists campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references campaigns(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  email text not null,
  status text not null default 'czeka'
    check (status in ('czeka','w_trakcie','wyslany','blad','pominiety')),
  error_kind text check (error_kind in
    ('odbicie','skarga','wypis','wycofana_zgoda','techniczny','walidacja')),
  error text,
  batch_id uuid references campaign_batches(id) on delete set null,
  resend_id text,
  sent_at timestamptz,
  constraint campaign_recipients_uq unique (campaign_id, email)
);
create index if not exists campaign_recipients_queue_idx on campaign_recipients (campaign_id, status);
create index if not exists campaign_recipients_batch_idx on campaign_recipients (batch_id);
create index if not exists campaign_recipients_resend_idx on campaign_recipients (resend_id)
  where resend_id is not null;

-- Deduplikacja zdarzeń webhooka (svix-id) i log minimalny
create table if not exists mail_events (
  svix_id text primary key,
  received_at timestamptz not null default now(),
  event_type text not null,
  email text,
  resend_id text,
  bounce_type text
);
create index if not exists mail_events_received_idx on mail_events (received_at);

-- Powiązanie zapytań z kontaktami
alter table inquiries add column if not exists contact_id uuid references contacts(id) on delete set null;
create index if not exists inquiries_contact_idx on inquiries (contact_id);
