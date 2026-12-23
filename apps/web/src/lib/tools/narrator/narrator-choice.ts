import type { NarratorChoice, NarratorSet } from '../../types/fact-edits.ts';

/** The teller of a first person who is none of the characters. */
export const NO_CHARACTER = 'none';

export const NOTHING_CHOSEN: NarratorChoice = { person: '', teller: '' };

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
