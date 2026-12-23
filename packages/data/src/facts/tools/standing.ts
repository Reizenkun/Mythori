import type { CheckFacts, DecisionKey, Standing, Subject } from '../types/decisions.ts';
import { missingForms } from './term-forms.ts';

/**
 * The questions the facts leave open, whether or not a line needs the answer: a speaker who has no
 * card, a character with no gender, a title nobody has said the bearer of, and a scene nobody has
 * named the narrator of; in each language of the project, a character with no name, and a title with
 * no form for the gender of one who bears it. A title is a term that names a person.
 */
export function standing(facts: CheckFacts): Standing[] {
  return [
    ...withoutCard(facts),
    ...withoutGender(facts),
    ...withoutBearer(facts),
    ...withoutNarrator(facts),
    ...withoutName(facts),
    ...withoutForm(facts),
  ];
}

/** The key of a question: at most one decision of it stands in the project. */
export function standingKey({ question, subject, language }: Standing): string {
  return decisionKey({ question, subjectId: subjectIdOf(subject), language });
}

/** The key of the question a decision asks, the same as the question's own. */
export function decisionKey({ question, subjectId, language }: DecisionKey): string {
  return [question, subjectId, language ?? 'original'].join(' ');
}

/** The id of what a question is about. */
export function subjectIdOf(subject: Subject): string {
  if ('factId' in subject) {
    return subject.factId;
  }
  return 'sceneId' in subject ? subject.sceneId : subject.speakerId;
}

function withoutCard({ speakers, characters }: CheckFacts): Standing[] {
  const named = new Set(characters.map(({ sourceName }) => sourceName));
  return speakers
    .filter(({ designation }) => !named.has(designation))
    .map(({ id: speakerId }) => {
      return { question: 'speaker_card', subject: { speakerId }, language: null };
    });
}

function withoutGender({ characters }: CheckFacts): Standing[] {
  return characters
    .filter(({ gender, isRole }) => gender === null && !isRole)
    .map(({ id: factId }) => {
      return { question: 'character_gender', subject: { factId }, language: null };
    });
}

/** With no bearer, only a human's mark tells «none of the characters» from «nobody has said who». */
function withoutBearer({ terms }: CheckFacts): Standing[] {
  return terms
    .filter(
      ({ termKind, bearers, humanFields }) =>
        termKind === 'person' && bearers.length === 0 && !humanFields.includes('bearers'),
    )
    .map(({ id: factId }) => {
      return { question: 'term_bearer', subject: { factId }, language: null };
    });
}

function withoutNarrator({ scenes, narrators }: CheckFacts): Standing[] {
  const told = new Set(narrators.filter(isTold).map(({ sceneId }) => sceneId));
  return scenes
    .filter((id) => !told.has(id))
    .map((sceneId) => {
      return { question: 'scene_narrator', subject: { sceneId }, language: null };
    });
}

/**
 * Whether it is said who narrates. The first person is somebody's: with no card, only a human's
 * mark tells «none of the characters» from «nobody has said who».
 */
function isTold({ person, characterId, humanFields }: CheckFacts['narrators'][number]): boolean {
  if (person !== 'first') {
    return person !== null;
  }
  return characterId !== null || humanFields.includes('characterId');
}

function withoutName({ characters, languages }: CheckFacts): Standing[] {
  return languages.flatMap((language) =>
    characters
      .filter(({ names }) => (names[language] ?? null) === null)
      .map(({ id: factId }): Standing => {
        return { question: 'character_name', subject: { factId }, language };
      }),
  );
}

function withoutForm({ terms, characters, languages }: CheckFacts): Standing[] {
  const genders = new Map(characters.map(({ id, gender }) => [id, gender]));
  const titles = terms
    .filter(({ termKind }) => termKind === 'person')
    .map(({ id, bearers, forms }) => {
      const ofBearers = bearers.map(({ characterId }) => genders.get(characterId) ?? null);
      return { factId: id, forms, ofBearers };
    });
  return languages.flatMap((language) =>
    titles
      .filter(({ forms, ofBearers }) => missingForms(ofBearers, forms[language]).length > 0)
      .map(({ factId }): Standing => {
        return { question: 'term_form', subject: { factId }, language };
      }),
  );
}
