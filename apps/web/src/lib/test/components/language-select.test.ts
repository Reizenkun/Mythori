// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getLocale, type Locale, setLocale } from 'yapyak';
import LanguageSelect from '../../components/language-select.svelte';
import { isInScript } from '../languages/is-in-script.ts';

const KEY = 'mythori.locale';

let mounted: Record<string, unknown>;

function show(): void {
  mounted = mount(LanguageSelect, { target: document.body });
  flushSync();
}

function select(): HTMLSelectElement {
  const found = document.querySelector('select');
  if (found === null) {
    throw new Error('no language list on the page');
  }
  return found;
}

function labelText(): string {
  return document.querySelector('label')?.firstChild?.textContent?.trim() ?? '';
}

function statusText(): string | null {
  return document.querySelector('[role=status]')?.textContent ?? null;
}

function choose(code: Locale): void {
  select().value = code;
  select().dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  await unmount(mounted);
  vi.unstubAllGlobals();
  localStorage.clear();
  document.body.replaceChildren();
});

describe('the language list', () => {
  test('names each language in that language', () => {
    show();

    const options = [...select().options].map(({ value, text, lang }) => ({ value, text, lang }));
    expect(options).toEqual([
      { value: 'en', text: 'English', lang: 'en' },
      { value: 'ko', text: '한국어', lang: 'ko' },
      { value: 'ru', text: 'Русский', lang: 'ru' },
      { value: 'zh-Hans', text: '简体中文', lang: 'zh-Hans' },
    ]);
  });

  test('shows the current language and stores nothing until a choice is made', () => {
    setLocale('ru');

    show();

    expect(select().value).toBe('ru');
    expect(localStorage.length).toBe(0);
  });

  test('a choice changes the text, the language of the page and the stored value at once', () => {
    show();
    const labels = new Set<string>();

    for (const code of ['ko', 'zh-Hans', 'en', 'ru'] as const) {
      choose(code);

      expect(isInScript(code, labelText())).toBe(true);
      expect(select().value).toBe(code);
      expect(document.documentElement.lang).toBe(code);
      expect(localStorage.getItem(KEY)).toBe(code);
      expect(statusText()).toBeNull();
      labels.add(labelText());
    }
    expect(labels.size).toBe(4);
  });

  test('a choice the storage refuses holds for now, and a line says it will not be kept', () => {
    show();
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      },
    });

    choose('ru');

    expect(labelText()).toBe('Язык интерфейса');
    expect(getLocale()).toBe('ru');
    expect(document.documentElement.lang).toBe('ru');
    expect(statusText()).toBe('Язык не сохранится после перезапуска');

    vi.unstubAllGlobals();
    choose('ko');

    expect(localStorage.getItem(KEY)).toBe('ko');
    expect(statusText()).toBeNull();
  });
});
