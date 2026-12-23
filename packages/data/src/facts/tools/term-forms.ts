import { formGender } from '@mythori/shared/schemas/project/facts.ts';
import type { FormGender, Gender, TermForms } from '@mythori/shared/types/project/facts.ts';
import type { FormField } from '../types/facts.ts';

type HeldForms = Partial<Record<FormGender, string>>;

/** The forms as fields of their own, under the names a change and a human's marks give them. */
export function formFields(
  forms: TermForms | undefined,
): Partial<Record<FormField, string | null | undefined>> {
  return Object.fromEntries(
    formGender.options.map((gender) => [`forms.${gender}`, forms?.[gender]]),
  );
}

/** The forms held, with those sent in their places: null takes one away. */
export function formsAfter(held: HeldForms = {}, sent: TermForms = {}): HeldForms {
  const forms = formGender.options.flatMap((gender) => {
    const form = sent[gender] === undefined ? held[gender] : sent[gender];
    return typeof form === 'string' ? [[gender, form]] : [];
  });
  return Object.fromEntries(forms);
}

/**
 * The genders of a term's bearers that its translation has no form for, each once. A gender nobody
 * has said, and one the game does not show, need none: the translation itself stands for them.
 */
export function missingForms(
  genders: readonly (Gender | null)[],
  forms: HeldForms = {},
): FormGender[] {
  return formGender.options.filter(
    (gender) => genders.includes(gender) && forms[gender] === undefined,
  );
}
