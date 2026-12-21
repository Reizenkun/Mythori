import { type Locale, parseLocale, setLocale } from 'yapyak';

const STORAGE_KEY = 'mythori.locale';

// yapyak's own storage is not used: it refuses to switch the language when the write fails, and
// it throws at import when the page may not touch localStorage.

/** The language the user chose earlier; null when nothing is kept, it is not one of ours, or the storage cannot be read. */
export function storedLanguage(): Locale | null {
  try {
    return parseLocale(localStorage.getItem(STORAGE_KEY) ?? '') ?? null;
  } catch {
    return null;
  }
}

/** Keeps the choice for the next start. False when the storage refused it or does not hold it after the write. */
export function keepLanguage(code: Locale): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, code);
    return localStorage.getItem(STORAGE_KEY) === code;
  } catch {
    return false;
  }
}

/** Switches to the stored choice, if there is one. */
export function applyStoredLanguage(): void {
  const stored = storedLanguage();
  if (stored !== null) {
    setLocale(stored);
  }
}
