import { gender, narratorPerson, termKind } from '@mythori/shared/schemas/project/facts.ts';
import type {
  FactKind,
  Gender,
  NarratorPerson,
  TermKind,
} from '@mythori/shared/types/project/facts.ts';
import type { AddressView } from '@mythori/shared/types/project/facts-api.ts';
import { t } from 'yapyak';
import type { CardNames } from '../../types/facts.ts';
import { cardsIn } from './cards.ts';

type LineKind = Extract<AddressView['voice'], { lineKind: unknown }>['lineKind'];

/** A character's gender, one the game keeps to itself among them. */
export function genderText(value: Gender): string {
  switch (value) {
    case 'male':
      return t('Male');
    case 'female':
      return t('Female');
    case 'other':
      return t('Other');
    case 'not_shown':
      return t('The game does not show it');
    default:
      return value satisfies never;
  }
}

/** What a term names. */
export function termKindText(kind: TermKind): string {
  switch (kind) {
    case 'person':
      return t('Person');
    case 'place':
      return t('Place');
    case 'item':
      return t('Item');
    case 'ability':
      return t('Ability');
    case 'organization':
      return t('Organization');
    case 'other':
      return t('Something else');
    default:
      return kind satisfies never;
  }
}

/** The person a scene is narrated in. */
export function personText(person: NarratorPerson): string {
  switch (person) {
    case 'first':
      return t('First person');
    case 'second':
      return t('Second person');
    case 'third':
      return t('Third person');
    default:
      return person satisfies never;
  }
}

/** The lines nobody speaks, by their kind: what stands where a form of address names its speaker. */
export function voiceText(kind: LineKind): string {
  switch (kind) {
    case 'dialogue':
      return t('Dialogue without a speaker');
    case 'narration':
      return t('Narration');
    case 'choice':
      return t('Choices');
    case 'name':
      return t('Names');
    case 'system':
      return t('System text');
    default:
      return kind satisfies never;
  }
}

/** The name of a fact's field, by the word the program has for it. */
export function fieldText(field: string): string {
  switch (field) {
    case 'name':
      return t('Name');
    case 'gender':
      return t('Gender');
    case 'manner':
      return t('Manner of speech');
    case 'note':
      return t('Note to the translator');
    case 'description':
      return t('Description');
    case 'target':
      return t('Translation');
    case 'form':
      return t('Form of address');
    case 'isRole':
      return t('A role, not one person');
    case 'termKind':
      return t('What it names');
    case 'bearers':
      return t('Who it is said of');
    case 'forms.male':
      return t('Translation for a man');
    case 'forms.female':
      return t('Translation for a woman');
    case 'forms.other':
      return t('Translation for another gender');
    case 'person':
      return t('Narrator');
    case 'characterId':
      return t('Who says “I”');
    default:
      return field;
  }
}

const NO_NAMES: CardNames = new Map();

/** What a field of a fact held or holds. A card with no name in `names` is told by its id. */
export function valueText(field: string, value: unknown, names = NO_NAMES): string {
  const cards = cardsIn(field, value);
  if (value === null || cards?.length === 0) {
    return t('Empty');
  }
  if (cards !== null) {
    return cards.map((id) => names.get(id) ?? id).join(', ');
  }
  switch (field) {
    case 'isRole':
      return value === true ? t('Yes') : t('No');
    case 'gender': {
      const known = gender.safeParse(value);
      return known.success ? genderText(known.data) : String(value);
    }
    case 'termKind': {
      const known = termKind.safeParse(value);
      return known.success ? termKindText(known.data) : String(value);
    }
    case 'person': {
      const known = narratorPerson.safeParse(value);
      return known.success ? personText(known.data) : String(value);
    }
    default:
      return String(value);
  }
}

/** What a human says who names none of the characters. */
export function noCharacterText(): string {
  return t('Not one of the characters');
}

/** What a changed field holds since: a human who leaves out whom it is about says it is nobody. */
export function afterText(field: string, value: unknown, names = NO_NAMES): string {
  return cardsIn(field, value)?.length === 0 ? noCharacterText() : valueText(field, value, names);
}

/** How many lines say or name the fact; for who narrates a scene, how many are its narration. */
export function touchedText(lines: number, fact?: FactKind): string {
  if (fact === 'narrator') {
    return t('{lines, plural, one {# line of narration} other {# lines of narration}}', { lines });
  }
  return t('{lines, plural, one {# line says or names it} other {# lines say or name it}}', {
    lines,
  });
}

/** How many of these lines have a translation from before the change. */
export function waitingText(count: number): string {
  return t('Still translated by the earlier facts: {count}', { count });
}

/** The id of a fact's row: a link to the fact leads there. */
export function factRowId(id: string): string {
  return `fact-${id}`;
}
