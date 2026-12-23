import type { NarratorAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { NarratorChoice, NarratorSet } from '../../types/fact-edits.ts';

/** The teller of a first person who is none of the characters. */
export const NO_CHARACTER = 'none';

export const NOTHING_CHOSEN: NarratorChoice = { person: '', teller: '' };

/** What the facts say of the narrator, as the choice that would say it. */
export function choiceOf(narrator: NarratorAnswer['narrator']): NarratorChoice {
  if (narrator === null || narrator.person === null) {
    return NOTHING_CHOSEN;
  }
  const { person, character } = narrator;
  const isNone = person === 'first' && narrator.humanFields.includes('characterId');
  return { person, teller: character?.id ?? (isNone ? NO_CHARACTER : '') };
}

/** The choice as an edit tells it; null for a first person of whom it is not said who he is. */
export function narratorSet({ person, teller }: NarratorChoice): NarratorSet | null {
  if (person === '') {
    return { person: null, characterId: null };
  }
  if (person !== 'first') {
    return { person, characterId: null };
  }
  return teller === '' ? null : { person, characterId: teller === NO_CHARACTER ? null : teller };
}
