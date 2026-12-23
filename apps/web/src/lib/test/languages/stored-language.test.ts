// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
// Loaded here, where no row's limit runs: the first load also transforms them and all they import,
// which took 2.6 s of the first row's 5 s in a full run. A start only evaluates them anew.
import '../../tools/languages/index.ts';
import 'yapyak';

const KEY = 'mythori.locale';

// A window opened for the first time on a system with these languages, the preferred one first.
function openFirstTime(systemLanguages: string[]): void {
  localStorage.clear();
  document.documentElement.removeAttribute('lang');
  vi.stubGlobal('navigator', { languages: systemLanguages, language: systemLanguages[0] ?? '' });
}

// yapyak picks its language while it loads, so each start loads the modules anew.
async function start() {
  vi.resetModules();
  const languages = await import('../../tools/languages/index.ts');
  const { getLocale } = await import('yapyak');
  languages.applyStoredLanguage();
  return { ...languages, getLocale };
}

function denied(): never {
  throw new DOMException('The operation is insecure.', 'SecurityError');
}

// A browser with site data blocked: reading the name localStorage throws by itself.
async function withStorageDenied(run: () => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  if (original === undefined) {
    throw new Error('the test environment has no localStorage of its own');
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: denied });
  try {
    await run();
  } finally {
    Object.defineProperty(globalThis, 'localStorage', original);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the language of a first start', () => {
  test.each([
    { system: ['ru-RU'], language: 'ru' },
    { system: ['en-GB'], language: 'en' },
    { system: ['ko-KR'], language: 'ko' },
    { system: ['zh-CN'], language: 'zh-Hans' },
    { system: ['zh-TW'], language: 'zh-Hans' },
    { system: ['fr-FR', 'ru'], language: 'ru' },
    { system: ['fr-FR'], language: 'en' },
    { system: [], language: 'en' },
  ])('a system in $system gives $language', async ({ system, language }) => {
    openFirstTime(system);

    const { getLocale } = await start();

    expect(getLocale()).toBe(language);
    expect(document.documentElement.lang).toBe(language);
    expect(localStorage.length).toBe(0);
  });
});

describe('the language of a later start on a Korean system', () => {
  test.each([
    { stored: 'ru', language: 'ru' },
    { stored: 'RU', language: 'ru' },
    { stored: 'zh-hans', language: 'zh-Hans' },
    { stored: 'fr', language: 'ko' },
    { stored: 'ru-RU', language: 'ko' },
    { stored: '', language: 'ko' },
    { stored: 'not a tag!!', language: 'ko' },
  ])('the stored value "$stored" gives $language', async ({ stored, language }) => {
    openFirstTime(['ko-KR']);
    localStorage.setItem(KEY, stored);

    const { getLocale } = await start();

    expect(getLocale()).toBe(language);
    expect(document.documentElement.lang).toBe(language);
  });

  test('a storage that refuses to be read gives the language of the system', async () => {
    openFirstTime(['ko-KR']);
    vi.stubGlobal('localStorage', { getItem: denied });

    const { getLocale, storedLanguage } = await start();

    expect(storedLanguage()).toBeNull();
    expect(getLocale()).toBe('ko');
  });

  test('a page that may not touch the storage starts in the language of the system', async () => {
    openFirstTime(['ko-KR']);

    await withStorageDenied(async () => {
      const { getLocale, storedLanguage } = await start();

      expect(storedLanguage()).toBeNull();
      expect(getLocale()).toBe('ko');
    });
  });
});

describe('keepLanguage', () => {
  test('keeps the choice for the next start', async () => {
    openFirstTime(['ko-KR']);
    const first = await start();

    expect(first.keepLanguage('ru')).toBe(true);
    expect(localStorage.getItem(KEY)).toBe('ru');

    const second = await start();
    expect(second.storedLanguage()).toBe('ru');
    expect(second.getLocale()).toBe('ru');
  });

  test('is false when the storage refuses the write', async () => {
    openFirstTime(['ko-KR']);
    const { keepLanguage } = await start();
    vi.stubGlobal('localStorage', { getItem: () => 'ru', setItem: denied });

    expect(keepLanguage('ru')).toBe(false);
  });

  test('is false when the storage drops the write without a word', async () => {
    openFirstTime(['ko-KR']);
    const { keepLanguage } = await start();
    vi.stubGlobal('localStorage', { getItem: () => 'ko', setItem: () => undefined });

    expect(keepLanguage('ru')).toBe(false);
  });

  test('is false when the page may not touch the storage', async () => {
    openFirstTime(['ko-KR']);
    const { keepLanguage } = await start();

    await withStorageDenied(async () => {
      expect(keepLanguage('ru')).toBe(false);
    });
  });
});
