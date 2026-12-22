import { flushSync } from 'svelte';
import { wordsOf } from './on-screen.ts';

/** The button with these words, or null. */
export function button(words: string, within: ParentNode = document): HTMLButtonElement | null {
  const buttons = [...within.querySelectorAll('button')];
  return buttons.find((candidate) => wordsOf(candidate) === words) ?? null;
}

/** Presses the button with these words, which a person can do only while it is there and enabled. */
export function press(words: string, within: ParentNode = document): void {
  const found = button(words, within);
  if (found === null || found.disabled) {
    throw new Error(`no button to press: ${words}`);
  }
  found.click();
  flushSync();
}

// The words of a label without those of the control inside it.
function labelWords(label: HTMLLabelElement): string {
  const texts = [...label.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
  const words = texts.map((node) => node.textContent ?? '');
  return words.join('').trim();
}

/** The words of every label on the page, in order. */
export function labels(): string[] {
  return [...document.querySelectorAll('label')].map(labelWords);
}

function labelled(words: string): HTMLLabelElement | null {
  const all = [...document.querySelectorAll('label')];
  return all.find((label) => labelWords(label) === words) ?? null;
}

/** The text field under this label, or null. */
export function textField(label: string): HTMLInputElement | null {
  return labelled(label)?.querySelector('input') ?? null;
}

/** The select under this label. */
export function select(label: string): HTMLSelectElement {
  const found = labelled(label)?.querySelector('select') ?? null;
  if (found === null) {
    throw new Error(`no select on the page: ${label}`);
  }
  return found;
}

/** What the select offers, in order. */
export function offered(label: string): (string | null)[] {
  return [...select(label).options].map(wordsOf);
}

/** The words the select shows, null when none of its options is picked. */
export function picked(label: string): string | null {
  // happy-dom does not renew selectedOptions after a new pick, nor selectedIndex after an option
  // before the picked one goes. The option's own word is always right.
  const option = [...select(label).options].find(({ selected }) => selected);
  return wordsOf(option ?? null);
}

/**
 * Picks an option by its words. A browser tells nothing when a person picks the option that is
 * already picked, so such a pick is refused here.
 */
export function pick(label: string, words: string): void {
  const control = select(label);
  const option = [...control.options].find((candidate) => wordsOf(candidate) === words);
  if (option === undefined || option.selected || control.disabled) {
    throw new Error(`${label} cannot be changed to ${words}`);
  }
  control.value = option.value;
  control.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

/** Types into the text field under this label. */
export function type(label: string, text: string): void {
  const field = textField(label);
  if (field === null || field.readOnly) {
    throw new Error(`no field to type in: ${label}`);
  }
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
