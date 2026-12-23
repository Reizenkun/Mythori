import { setImmediate as turn } from 'node:timers/promises';
import { namesOf } from '../../name-matching/index.ts';
import type { CheckFacts, Found, Standing } from '../types/decisions.ts';
import type { ChangedFact, TermWords, Touch, TouchLine } from '../types/touched.ts';
import { subjectIdOf } from './standing.ts';
import { isTouched, touchesOf } from './touched.ts';

// After so many lines the process gets a turn: 39 thousand lines and 200 questions took 0.8 s, and
// its other requests would wait for all of them.
const LINES_PER_TURN = 2000;

/** Which lines a question is about. */
interface About {
  /** The one who has to say a line for it to be asked; null when any line it is about will do. */
  speaker: string | null;
  touches: Touch[];
}

/**
 * The questions some line needs the answer to, each with the ids of the lines its answer would
 * touch, in the order of the lines. A question about a speaker or a card is asked only when he says
 * a line: one whom the lines only name is left out. So is a title no line holds, and a scene with
 * no narration that nobody speaks.
 */
export async function foundIn(
  candidates: readonly Standing[],
  facts: CheckFacts,
  lines: readonly TouchLine[],
): Promise<Found[]> {
  // All of it is taken before the first turn: a caller that changes its lists changes nothing here.
  const read = lines.map((line) => ({ ...line }));
  const speaking = new Set(read.map(({ speaker }) => speaker));
  const asked = structuredClone(candidates)
    .map((candidate): About & { found: Found } => {
      return { ...aboutOf(candidate, facts), found: { ...candidate, lineIds: [] } };
    })
    .filter(({ speaker }) => speaker === null || speaking.has(speaker));
  for (const [index, line] of read.entries()) {
    if (index > 0 && index % LINES_PER_TURN === 0) {
      await turn();
    }
    for (const { touches, found } of asked) {
      if (isTouched(line, touches)) {
        found.lineIds.push(line.id);
      }
    }
  }
  return asked.map(({ found }) => found).filter(({ lineIds }) => lineIds.length > 0);
}

function aboutOf({ question, subject }: Standing, facts: CheckFacts): About {
  const id = subjectIdOf(subject);
  switch (question) {
    case 'speaker_card': {
      const { designation } = one(facts.speakers, id);
      return { speaker: designation, touches: [{ by: 'speaker', designation }] };
    }
    // Which value the answer gives is all one: any that was not there touches the same lines.
    case 'character_gender':
      return aboutCard(facts, id, { gender: 'other' });
    case 'character_name':
      return aboutCard(facts, id, { name: 'a name' });
    case 'term_bearer':
      return aboutTitle(facts, id, { bearers: ['a character'] });
    case 'term_form':
      return aboutTitle(facts, id, { 'forms.other': 'a form' });
    case 'scene_narrator': {
      const narrator: ChangedFact = { fact: 'narrator', sceneId: id };
      return { speaker: null, touches: answerTouches(narrator, { person: 'third' }) };
    }
    default:
      throw new Error(`no rule says which lines the question ${question satisfies never} is about`);
  }
}

function aboutCard(facts: CheckFacts, id: string, answer: Record<string, unknown>): About {
  const { sourceName: speaker } = one(facts.characters, id);
  return { speaker, touches: answerTouches(changedCard(facts, id), answer) };
}

function aboutTitle(facts: CheckFacts, id: string, answer: Record<string, unknown>): About {
  return { speaker: null, touches: answerTouches({ fact: 'term', ...wordsOf(facts, id) }, answer) };
}

/** The lines touched by the change that gives a fact the answer where it held nothing. */
function answerTouches(changed: ChangedFact, answer: Record<string, unknown>): Touch[] {
  return touchesOf({ before: null, after: answer, humanBefore: [] }, changed);
}

function changedCard(facts: CheckFacts, id: string): ChangedFact {
  const { terms, narrators } = facts;
  const cards = cardNames(facts);
  const titles = terms.filter(
    ({ termKind, bearers }) =>
      termKind === 'person' && bearers.some(({ characterId }) => characterId === id),
  );
  return {
    fact: 'character',
    card: one(cards, id),
    others: cards.filter((card) => card.id !== id),
    titles: titles.map((title) => wordsOf(facts, title.id)),
    narrated: narrators.filter(({ characterId }) => characterId === id).map((row) => row.sceneId),
  };
}

function wordsOf(facts: CheckFacts, termId: string): TermWords {
  const names = cardNames(facts).flatMap((card) => namesOf(card));
  const otherTerms = facts.terms.filter(({ id }) => id !== termId).map(({ source }) => source);
  return { source: one(facts.terms, termId).source, others: [...names, ...otherTerms] };
}

function cardNames({ characters }: CheckFacts) {
  return characters.map(({ id, sourceName, aliases }) => ({ id, source: sourceName, aliases }));
}

function one<Row extends { id: string }>(rows: readonly Row[], id: string): Row {
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined) {
    throw new Error('a question is about something that is not among the facts read');
  }
  return row;
}
