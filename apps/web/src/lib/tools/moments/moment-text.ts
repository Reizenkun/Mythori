import { locale } from '@yapyak/svelte';

/**
 * The day and the time of a moment, given in ms, by the machine's clock and in the interface's
 * language. Read in the markup or in a `$derived`, it follows a switch of the language.
 */
export function momentText(at: number): string {
  const style = { dateStyle: 'medium', timeStyle: 'short' } as const;
  return new Intl.DateTimeFormat(locale.current, style).format(at);
}
