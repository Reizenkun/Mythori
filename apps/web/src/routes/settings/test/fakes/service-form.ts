import type { ServiceKind } from '@mythori/shared/types/model-services.ts';
import { flushSync } from 'svelte';
import { wordsOf } from './on-screen.ts';

type FieldLabel = 'Name' | 'Address' | 'Key';

function labels(): HTMLLabelElement[] {
  return [...document.querySelectorAll<HTMLLabelElement>('form label')];
}

// The words of a label alone: its field lies inside it, and a list has words of its own.
function labelWords(label: HTMLLabelElement): string | null {
  return label.firstChild?.textContent?.trim() ?? null;
}

/** Every label of the form, from its top. */
export function labelTexts(): (string | null)[] {
  return labels().map(labelWords);
}

function found<T>(element: T | null | undefined, name: string): T {
  if (!element) {
    throw new Error(`the form shows no ${name}`);
  }
  return element;
}

/** The field under this English label. */
export function field(label: FieldLabel): HTMLInputElement {
  const own = labels().find((candidate) => labelWords(candidate) === label);
  return found(own?.querySelector('input'), label);
}

export function kindList(): HTMLSelectElement {
  return found(document.querySelector<HTMLSelectElement>('form select'), 'list of kinds');
}

export function addButton(): HTMLButtonElement {
  return found(document.querySelector<HTMLButtonElement>('form button'), 'button');
}

/** What the form says is under way: an empty text for nothing. */
export function formStatus(): string | null {
  return wordsOf(document.querySelector('form [role=status]'));
}

export function typeInto(label: FieldLabel, text: string): void {
  const input = field(label);
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

export function chooseKind(kind: ServiceKind): void {
  const list = kindList();
  list.value = kind;
  list.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

/**
 * Has the form sent as Enter in one of its inputs does: the test's page gives the key no such
 * power of its own.
 */
export function pressEnter(): void {
  found(document.querySelector('form'), 'form').requestSubmit();
  flushSync();
}

export function pressAdd(): void {
  addButton().click();
  flushSync();
}
