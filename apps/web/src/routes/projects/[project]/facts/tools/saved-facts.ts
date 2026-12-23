import { formGender } from '@mythori/shared/schemas/project/facts.ts';
import type {
  CharacterView,
  FactsAnswer,
  TermView,
} from '@mythori/shared/types/project/facts-api.ts';
import type { Changes } from '../types/facts.ts';

type Fact = FactsAnswer['characters' | 'terms' | 'addresses'][number];

function withFields<Changed extends Fact>(fact: Changed, changes: Changes): Changed {
  const fields = Object.entries(changes).filter(([field]) => field in fact);
  const humanFields = [...new Set([...fact.humanFields, ...Object.keys(changes)])];
  return { ...fact, ...Object.fromEntries(fields), humanFields };
}

function bearersOf(
  { bearers }: TermView,
  { bearers: given }: Changes,
  characters: readonly CharacterView[],
): TermView['bearers'] {
  if (typeof given !== 'object' || given === null) {
    return bearers;
  }
  const names = new Map(characters.map(({ id, sourceName }) => [id, sourceName]));
  return given.map(({ characterId, firstSceneId = null, lastSceneId = null }) => {
    const sourceName = names.get(characterId) ?? characterId;
    return { characterId, sourceName, firstSceneId, lastSceneId };
  });
}

function formsOf({ forms }: TermView, changes: Changes): TermView['forms'] {
  const held = formGender.options.flatMap((gender) => {
    const given = changes[`forms.${gender}`];
    const form = given === undefined ? forms[gender] : given;
    return typeof form === 'string' ? [[gender, form]] : [];
  });
  return Object.fromEntries(held);
}

/** The facts with an edit of one of them in its place. An id is of one fact, whatever its kind. */
export function withSaved(answer: FactsAnswer, id: string, changes: Changes): FactsAnswer {
  const { characters, terms, addresses } = answer;
  const renewed = <Changed extends Fact>(fact: Changed): Changed =>
    fact.id === id ? withFields(fact, changes) : fact;
  return {
    ...answer,
    characters: characters.map(renewed),
    terms: terms.map((term) =>
      term.id === id
        ? {
            ...withFields(term, changes),
            bearers: bearersOf(term, changes, characters),
            forms: formsOf(term, changes),
          }
        : term,
    ),
    addresses: addresses.map(renewed),
  };
}
