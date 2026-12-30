// Przyjęcie zgłoszenia z formularza /kontakt/: limit, zapis w bazie, powiadomienie e-mailem.
// Kolejność ma znaczenie: zapis w bazie idzie przed wysyłką, więc błąd Resend nie kasuje zgłoszenia.
// Bez DATABASE_URL działa sama wysyłka (jak dotąd). Bez RESEND_API_KEY zgłoszenie trafia tylko do bazy.
import { env } from '../panel/db';
import { esc, sendMail, NADAWCA_ADRES } from '../panel/mail';
import { hashWithSalt } from '../wspolne/normalize';
import { createInquiry, checkFormLimit, setInquiryMail } from './store';
import { validateInquiry, type InquiryInput } from './model';

export type WynikZgloszenia =
  | { ok: true; zapisano: boolean; wyslano: boolean }
  | { ok: false; blad: 'dane' | 'limit' | 'konfiguracja' | 'wysylka' };

/** Adres biura: CONTACT_TO z Vercel (opcjonalnie), domyślnie adres nadawcy MAS. */
function adresBiura(): string {
  return env('CONTACT_TO')?.trim() || NADAWCA_ADRES;
}

// Limit w pamięci, gdy nie ma bazy: 5 zgłoszeń na godzinę z jednego adresu IP.
const PAMIEC_LIMIT = 5;
const PAMIEC_OKNO_MS = 60 * 60 * 1000;
const pamiecZgloszen = new Map<string, number[]>();

function limitPamiec(ip: string): boolean {
  const teraz = Date.now();
  const ostatnie = (pamiecZgloszen.get(ip) ?? []).filter((t) => teraz - t < PAMIEC_OKNO_MS);
  if (ostatnie.length >= PAMIEC_LIMIT) {
    pamiecZgloszen.set(ip, ostatnie);
    return false;
  }
  ostatnie.push(teraz);
  pamiecZgloszen.set(ip, ostatnie);
  return true;
}

/** Treść powiadomienia dla biura: nadawca w nagłówku Reply-To, więc odpowiedź trafia do osoby piszącej. */
function powiadomienie(v: InquiryInput, sourcePage: string) {
  const subject = `Wiadomość ze strony: ${v.name}`;
  const html = `<p><strong>Od:</strong> ${esc(v.name)} &lt;${esc(v.email)}&gt;</p>
<p style="white-space:pre-wrap">${esc(v.message)}</p>
<p style="font-size:12.5px;color:#5b6b78">Zgłoszenie z formularza na stronie ${esc(sourcePage)}. Odpowiedz na ten e-mail, a trafi do nadawcy.</p>`;
  const text = `${v.message}\n\n--\n${v.name}\n${v.email}\nWysłano przez formularz na stronie. Odpowiedź trafi do nadawcy.`;
  return { subject, html, text };
}

/**
 * Przyjmuje zgłoszenie. `ip` to adres klienta (tylko do skrótu w limicie), `sourcePage` to strona formularza.
 * Walidacja zakłada, że honeypot (pole pułapki) został już sprawdzony przez endpoint.
 */
export async function przyjmijZgloszenie(
  raw: Record<string, unknown>,
  ip: string,
  sourcePage = '/kontakt/',
): Promise<WynikZgloszenia> {
  const walidacja = validateInquiry(raw);
  if (!walidacja.ok) return { ok: false, blad: 'dane' };
  const v = walidacja.value;

  const maBaze = Boolean(env('DATABASE_URL'));
  let zapisano = false;
  let inquiryId: string | null = null;

  if (!maBaze) {
    // Bez bazy limit działa w pamięci instancji (orientacyjnie: każda instancja liczy osobno).
    if (!limitPamiec(ip)) return { ok: false, blad: 'limit' };
  }

  if (maBaze) {
    // Limit z bazy. Gdy baza nie odpowiada, odrzucamy (fail-closed): nie wysyłamy bez kontroli.
    // Zapis zgłoszenia nadal jest próbowany osobno, więc błąd bazy nie kasuje wysyłki do biura.
    const ipHash = hashWithSalt('ip', ip);
    let dozwolone = false;
    try {
      dozwolone = await checkFormLimit(ipHash, hashWithSalt('email', v.email));
    } catch (err) {
      console.error('Zapytanie: limit niedostępny', (err as Error)?.name);
      return { ok: false, blad: 'wysylka' };
    }
    if (!dozwolone) return { ok: false, blad: 'limit' };
    try {
      inquiryId = await createInquiry({ name: v.name, email: v.email, message: v.message, sourcePage, ipHash });
      zapisano = true;
    } catch (err) {
      console.error('Zapytanie: zapis w bazie nie powiódł się', (err as Error)?.name);
    }
  }

  let wyslano = false;
  let blad: string | null = null;
  const brakKlucza = !env('RESEND_API_KEY');
  if (brakKlucza) {
    blad = 'Brak RESEND_API_KEY';
  } else {
    try {
      const { subject, html, text } = powiadomienie(v, sourcePage);
      wyslano = await sendMail({ to: adresBiura(), subject, html, text, replyTo: v.email });
      if (!wyslano) blad = 'Resend odrzucił wysyłkę';
    } catch (err) {
      console.error('Zapytanie: wysyłka nie powiodła się', (err as Error)?.name);
      blad = 'Błąd połączenia z Resend';
    }
  }

  if (inquiryId) {
    try {
      await setInquiryMail(inquiryId, wyslano, wyslano ? null : blad);
    } catch (err) {
      console.error('Zapytanie: nie zapisano wyniku wysyłki', (err as Error)?.name);
    }
  }

  if (zapisano || wyslano) return { ok: true, zapisano, wyslano };
  // Nic nie zapisano i nic nie wysłano: użytkownik musi wiedzieć, że trzeba napisać inaczej.
  return { ok: false, blad: brakKlucza && !maBaze ? 'konfiguracja' : 'wysylka' };
}
