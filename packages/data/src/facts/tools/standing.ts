import type { CheckFacts, DecisionKey, Standing, Subject } from '../types/decisions.ts';

/**
 * The questions the facts leave open, whether or not a line needs the answer: a speaker who has no
 * card, a character with no gender, and one with no name in a language of the project.
 */
export function standing(facts: CheckFacts): Standing[] {
  return [...withoutCard(facts), ...withoutGender(facts), ...withoutName(facts)];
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

function withoutName({ characters, languages }: CheckFacts): Standing[] {
  return languages.flatMap((language) =>
    characters
      .filter(({ names }) => (names[language] ?? null) === null)
      .map(({ id: factId }): Standing => {
        return { question: 'character_name', subject: { factId }, language };
      }),
  );
}
