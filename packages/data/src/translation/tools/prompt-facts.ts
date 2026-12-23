import type { Gender } from '@mythori/shared/types/project/facts.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { FactsView } from '../../facts/index.ts';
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

/** What a request tells of the game's facts: the characters first, then the terms. */
export function promptFacts({ characters, terms, addresses }: FactsView): PromptFacts {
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
  return { names: [...cards, ...terms.map(nameOfTerm)], unspoken };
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

function nameOfTerm({ source, target, note, humanFields }: TermView): PromptName {
  return {
    kind: 'term',
    source,
    aliases: [],
    target,
    // A model's note of a term is a description of it, not a rule.
    note: humanFields.includes('note') ? note : null,
    mentionNote: null,
  };
}

/** The parts that say something as one note; null when none does. */
function joined(parts: readonly (string | null)[]): string | null {
  return parts.filter((part) => part?.trim()).join('; ') || null;
}
