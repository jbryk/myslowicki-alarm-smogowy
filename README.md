# Mysłowicki Alarm Smogowy — strona i panel

Strona internetowa Mysłowickiego Alarmu Smogowego (MAS), oddolnego ruchu mieszkańców
Mysłowic na rzecz czystego powietrza. Zbudowana w [Astro](https://astro.build) 7, hosting na Vercel.

Składa się z dwóch części:

- **strona publiczna** — statyczne strony (Start, O nas, Historia, Dla mieszkańca, Aktualności, Kontakt),
  działa bez żadnych zmiennych środowiskowych;
- **panel** (`/admin/` do logowania, `/panel/` po zalogowaniu) — dla zespołu MAS: zapytania z formularza,
  kontakty (import, listy, weryfikacja), wysyłki e-mail, edycja aktualności i osi czasu, zespół, baza danych.
  Działa na Neon Postgres, wysyła maile przez Resend, zapisuje treści commitami na gałąź `main` (GitHub API).

Repozytorium: `jbryk/myslowicki-alarm-smogowy`, gałąź `main` (z niej Vercel buduje stronę).

## Uruchomienie lokalne

```bash
npm install
npm run dev      # http://localhost:4321
npm run build    # build produkcyjny (Vercel) do .vercel/output
npm run check    # astro check (typy i składnia plików .astro)
npx tsc --noEmit # typy plików TypeScript
```

Bez zmiennych środowiskowych strona publiczna działa normalnie. Panel pokazuje czytelny komunikat
po polsku, że brakuje bazy danych (`/panel/`, `/admin/` i `/api/panel/*` zwracają 503).
Aby pracować nad panelem lokalnie, podaj zmienne z tabeli poniżej (np. w pliku `.env` albo w
`.env.local` ładowanym przez `node --env-file`). Plik z sekretami nie trafia do repozytorium.

## Zmienne środowiskowe (Vercel → Settings → Environment Variables)

| Zmienna | Wymagana | Do czego |
|---|---|---|
| `DATABASE_URL` | tak (panel) | połączenie z Neon Postgres (pooler) |
| `DATABASE_URL_UNPOOLED` | zalecana | bezpośrednie połączenie z Neon, używane przez migracje |
| `PANEL_ADMIN_EMAIL` | tak (pierwsze uruchomienie) | adres pierwszego administratora; konto zakładane tylko, gdy tabela `users` jest pusta |
| `RESEND_API_KEY` | tak (wysyłka) | klucz API Resend (zapytania, kody logowania, wysyłki) |
| `RESEND_WEBHOOK_SECRET` | tak (zdarzenia odbić) | sekret podpisu webhooka Resend (`whsec_…`) |
| `GITHUB_CONTENT_TOKEN` | tak (edycja strony) | token GitHub do zapisu aktualności i osi czasu |
| `NADAWCA_ADRES` | zalecana | adres pocztowy MAS w stopce wysyłek (dane nadawcy w wiadomościach handlowych); bez niego stopka ma tylko nazwę i e-mail |
| `IP_SALT` | zalecana | sól do skrótów adresów IP w limitach (bez niej wyprowadzana z `DATABASE_URL`) |
| `UNSUB_SECRET` | nie | klucz podpisu linków wypisu; domyślnie losowy, zapisany w bazie (tabela `app_secrets`, migracja 004). Zmiana unieważnia wysłane linki |
| `LOGIN_CODE_SECRET` | zalecana | klucz do skrótów kodów logowania (bez niego wyprowadzany z `DATABASE_URL`) |
| `CONTACT_TO` | nie | adres biura, na który idą zgłoszenia z formularza `/kontakt/` (domyślnie adres nadawcy MAS) |
| `MARKETING_FROM` | nie | nadawca wysyłek (domyślnie „Mysłowicki Alarm Smogowy <kontakt@…>”) |
| `MARKETING_REPLY_TO` | nie | adres odpowiedzi dla wysyłek bez własnego |
| `MARKETING_DAILY_CAP` | nie | dzienny limit wysyłek |
| `OAUTH_GITHUB_CLIENT_ID`, `OAUTH_GITHUB_CLIENT_SECRET` | nie | logowanie GitHub dla starego edytora `/cms/` (Sveltia) |
| `AIRLY_API_KEY`, `LOOKO…` | nie | źródła danych o powietrzu (widżet na stronie) |

Wszystkie sekrety wpisuj tylko w Vercel (lub lokalny plik `.env`, który nie trafia do git).

## Kroki wdrożenia panelu

### 1. Baza danych (Neon)

1. W Vercel: Storage → Neon Postgres (lub Neon bezpośrednio), podłącz bazę do projektu.
   Vercel doda `DATABASE_URL` i `DATABASE_URL_UNPOOLED`.
2. Migracje (`db/migrations/001_…`, `002_…`, `003_…`) uruchamiają się same przy pierwszym logowaniu
   i z przycisku w **Ustawienia → Baza danych**. Ręcznie można też:
   `DATABASE_URL_UNPOOLED=… node scripts/db-migrate.mjs`.
3. Nowe migracje dopisuj jako `db/migrations/004_nazwa.sql` (trzy cyfry, bez `begin`/`commit`).

### 2. Pierwszy administrator

1. Ustaw `PANEL_ADMIN_EMAIL` na swój adres. Konto zakłada się przy pustej tabeli `users`.
2. Wejdź na `/admin/haslo/`, podaj ten adres i kliknij „Nie pamiętasz hasła?”. Link do ustawienia hasła
   przyjdzie na ten adres (działa 20 minut, raz). Hasło ustawia tylko właściciel adresu.
3. Logowanie: e-mail + hasło, potem 6-cyfrowy kod z maila (ważny krótko, limit prób).

Kolejne osoby dodaje administrator w **Ustawienia → Zespół**.

### 3. Resend (wysyłka maili)

1. Załóż konto w [Resend](https://resend.com) i dodaj domenę `myslowicki-alarm-smogowy.pl`.
2. Resend pokaże rekordy DNS do dodania u dostawcy domeny (rekordy DKIM typu TXT, SPF dla subdomeny
   wysyłkowej ). NIE dodawaj rekordu MX dla `@` (odbiór poczty w Resend): przejąłby skrzynkę kontakt@. Poczekaj na weryfikację
   (status „Verified”). Zalecane jest też rekord DMARC (TXT `_dmarc`), np. `v=DMARC1; p=none; rua=mailto:kontakt@myslowicki-alarm-smogowy.pl`.
3. Utwórz klucz API (uprawnienie do wysyłania) i wpisz go jako `RESEND_API_KEY`.
4. Webhook: Resend → Webhooks → dodaj endpoint `https://myslowicki-alarm-smogowy.pl/api/resend/webhook`
   z zdarzeniami `email.bounced`, `email.complained`, `email.suppressed`, `email.failed`.
   Skopiuj sekret podpisu (`whsec_…`) do `RESEND_WEBHOOK_SECRET`.

Adres nadawcy to `kontakt@myslowicki-alarm-smogowy.pl` (zapytania z formularza trafiają na ten sam adres,
z nagłówkiem Reply-To ustawionym na adres osoby piszącej).

### 4. Token GitHub (edycja strony)

1. GitHub → Settings → Developer settings → Fine-grained tokens → nowy token.
2. Repozytorium: `jbryk/myslowicki-alarm-smogowy`. Uprawnienia: **Contents: Read and write**,
   **Commit statuses: Read**.
3. Wpisz token jako `GITHUB_CONTENT_TOKEN`. Panel zapisuje zmiany jako commity na `main`
   (autor „Jerzy Bryk”); po zapisie Vercel sam buduje stronę (ok. 1–2 min).

### 5. Sprawdzenie

- `/admin/` → logowanie, `/panel/` → pulpit (pokazuje brakujące zmienne i oczekujące migracje),
- `/kontakt/` → wyślij testowe zgłoszenie; pojawi się w **Obsługa → Zapytania** i przyjdzie mail,
- **Ustawienia → Baza danych** → „Wszystkie migracje zastosowane”.

## Panel: moduły

- **Pulpit** — stan konfiguracji i migracji, skróty.
- **Zapytania** — zgłoszenia z formularza `/kontakt/`: status, właściciel, notatki wewnętrzne, usuwanie (admin).
  Limit: 5 zgłoszeń na godzinę z adresu IP i 3 na godzinę na jeden e-mail.
- **Kontakty** — import (CSV, Google, vCard), kategorie (nieprzypisany, media, urząd, instytucja, szkoła,
  rada dzielnicy, partner, mieszkaniec, prywatny, do usunięcia), listy, weryfikacja propozycji kategorii.
  Import ustawia tylko kategorie „prywatny” i „do usunięcia”; resztę zatwierdza człowiek.
- **Wysyłki** — kampania: szkic, odbiorcy (filtry, listy, ręczny wybór), wiadomość testowa do administratora,
  potwierdzenie (skrót treści), wysyłka porcjami, pauza, hamulec przy odbiciach. Wypisy działają jednym
  kliknięciem (nagłówek `List-Unsubscribe`). Wysyłka wymaga potwierdzenia administratora.
- **Strona www** — aktualności (edytor Markdown, zdjęcie jpg/png/webp do 2,5 MB) i oś czasu (`src/data/timeline.json`).
  Zapis sprawdza wersję pliku (sha), więc nie nadpisze cudzej zmiany.
- **Ustawienia** — Zespół (role, reset hasła, wyłączanie) i Baza danych (migracje; tylko administrator).

## Bezpieczeństwo (skrót)

- Logowanie hasłem i kodem e-mail, limity prób, sesje w bazie (skróty tokenów, nie same tokeny).
- Ochrona CSRF w `src/middleware.ts` (własna, zamiast wbudowanej w Astro; wyjątki: wypis i webhook).
- Podpis webhooka Resend (Svix) sprawdzany HMAC; zdarzenia deduplikowane po `svix-id`.
- Treści HTML z panelu są czyszczone (sanityzacja), a wysyłki wymagają potwierdzenia.

## Struktura

- `src/pages/` — strony publiczne i panel (`panel/`, `admin/`), wypis (`wypis/`)
- `src/pages/api/` — endpointy: `kontakt.ts` (formularz), `panel/*` (panel), `resend/webhook.ts`, `wypis/[token].ts`
- `src/lib/panel/` — baza, logowanie, sesje, maile systemowe
- `src/lib/zapytania/`, `src/lib/kontakty/`, `src/lib/wysylki/`, `src/lib/resend/` — moduły panelu
- `src/lib/tresci/` — zapis treści do GitHuba (aktualności, oś czasu, zdjęcia)
- `src/lib/wspolne/` — migracje, sekrety, normalizacja, tokeny wypisu
- `src/content/aktualnosci/` — wpisy aktualności (Markdown), `src/data/timeline.json` — oś czasu
- `db/migrations/` — migracje SQL Neon
- `src/components/panel/`, `src/styles/panel.css` — układ i styl panelu

## Do dokończenia

- Zgoda na kontakt w formularzu `/kontakt/` (pole zgody RODO) — decyzja właściciela.
- Zasady wysyłek: kontakty „Nieprzypisany” i „Mieszkaniec” dostają wiadomości tylko ze zgodą, „Prywatny” i „Do usunięcia” nigdy (`src/lib/kontakty/model.ts`).
- Powiązanie zgłoszeń z kartami kontaktów (`inquiries.contact_id`).
- Stronicowanie listy zapytań (dziś pierwsze 50 wyników).
- Stary edytor `/cms/` (Sveltia) równolegle z panelem — do wyłączenia, gdy panel będzie sprawdzony na produkcji.

---

Inicjatywa obywatelska, niezwiązana z Urzędem Miasta Mysłowice.
