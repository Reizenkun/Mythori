import { locale } from '@yapyak/svelte';

/**
 * The name of a language in the interface's language: `ja` is "Japanese" in English. A tag that
 * names no known language is given as it is. Read in the markup or in a `$derived`, it follows a
 * switch of the interface's language.
 */
export function languageName(tag: string): string {
  return new Intl.DisplayNames(locale.current, { type: 'language' }).of(tag) ?? tag;
}

/** The names of several languages as one list, in the order given. */
export function languageNames(tags: readonly string[]): string {
  return new Intl.ListFormat(locale.current).format(tags.map(languageName));
}
