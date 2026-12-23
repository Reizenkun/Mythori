import type { Gender } from '@mythori/shared/types/project/facts.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { FactsView } from '../../facts/index.ts';
import { bearersAt } from '../../facts/index.ts';
import type { PromptFacts } from '../types/translation.ts';

type CharacterView = FactsView['characters'][number];
type TermView = FactsView['terms'][number];

/** A gender as the prompt says it. One nobody has said yet is not told at all. */
const GENDER_WORDS: Readonly<Record<Gender, string>> = {
  male: 'male',
  female: 'female',
  other: 'non-binary',
  not_shown: 'the game never shows their gender: word every line so that no form shows one',
};

/**
 * What a request for lines of the scene tells of the game's facts: the characters first, then the
 * terms. `sceneOrder` has the place of each scene of the project.
 */
export function promptFacts(
  { characters, terms, addresses }: FactsView,
  sceneId: string,
  sceneOrder: ReadonlyMap<string, number>,
): PromptFacts {
  const forms = new Map<string, string>();
  const unspoken: PromptFacts['unspoken'] = {};
  for (const { voice, form } of addresses) {
    // The voice keeps no fixed form in the language, or nobody has said which.
    if (form === null) {
      continue;
    }
    if ('speakerId' in voice) {
      forms.set(voice.speakerId, form);
    } else {
      unspoken[voice.lineKind] = form;
    }
  }
  const cards = characters.map((card) => nameOfCharacter(card, forms.get(card.id)));
  const genders = new Map(characters.map(({ id, gender }) => [id, gender]));
  const named = terms.map((term) => {
    const ofBearers = bearersAt(term, sceneId, sceneOrder).map((id) => genders.get(id) ?? null);
    return nameOfTerm(term, formFor(term, ofBearers));
  });
  return { names: [...cards, ...named], unspoken };
}

/**
 * How a character speaks, and how it addresses others, shows in no line that only names it. There
 * its note is told only when a human set it: a model's is a description, not a rule.
 */
function nameOfCharacter(card: CharacterView, form: string | undefined): PromptName {
  const { sourceName, aliases, gender, name, manner, note, humanFields } = card;
  const genderWord = gender === null ? null : GENDER_WORDS[gender];
  // «To one person»: a line said to several keeps the plural its language has for them.
  const address = form === undefined ? null : `says «${form}» to one person they speak to`;
  return {
    kind: 'character',
    source: sourceName,
    aliases,
    target: name,
    note: joined([genderWord, manner, note, address]),
    mentionNote: joined([genderWord, humanFields.includes('note') ? note : null]),
  };
}

/**
 * The form of a title for the genders of those who bear it in a scene. Null when they are not all
 * of one gender, or nobody said of which, or the language has no form for it: whom of them a line
 * means, the code cannot tell.
 */
function formFor({ termKind, forms }: TermView, genders: readonly (Gender | null)[]) {
  const [gender = null, ...others] = new Set(genders);
  const isOfOne = gender !== null && gender !== 'not_shown' && others.length === 0;
  return termKind === 'person' && isOfOne ? (forms[gender] ?? null) : null;
}

function nameOfTerm(
  { source, target, note, humanFields }: TermView,
  form: string | null,
): PromptName {
  return {
    kind: 'term',
    source,
    aliases: [],
    target: form ?? target,
    // A model's note of a term is a description of it, not a rule.
    note: humanFields.includes('note') ? note : null,
    mentionNote: null,
  };
}

/** The parts that say something as one note; null when none does. */
function joined(parts: readonly (string | null)[]): string | null {
  return parts.filter((part) => part?.trim()).join('; ') || null;
}
