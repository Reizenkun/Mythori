import { setImmediate as turn } from 'node:timers/promises';
import { namesOf } from '../../name-matching/index.ts';
import type { CheckFacts, Found, Standing } from '../types/decisions.ts';
import type { ChangedFact, Touch, TouchLine } from '../types/touched.ts';
import { subjectIdOf } from './standing.ts';
import { isTouched, touchesOf } from './touched.ts';

// After so many lines the process gets a turn: 39 thousand lines and 200 questions took 0.8 s, and
// its other requests would wait for all of them.
const LINES_PER_TURN = 2000;

/** Whose lines make a question worth asking, and which lines it is about. */
interface About {
  designation: string;
  touches: Touch[];
}

/**
 * The questions some line needs the answer to, each with the ids of the lines its answer would
 * touch, in the order of the lines. A question about a speaker or a card is asked only when he says
 * a line: one whom the lines only name is left out.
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
    .filter(({ designation }) => speaking.has(designation));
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
  return asked.map(({ found }) => found);
}

function aboutOf({ question, subject }: Standing, facts: CheckFacts): About {
  const id = subjectIdOf(subject);
  switch (question) {
    case 'speaker_card': {
      const { designation } = one(facts.speakers, id);
      return { designation, touches: [{ by: 'speaker', designation }] };
    }
    // Which value the answer gives is all one: any that was not there touches the same lines.
    case 'character_gender':
      return aboutCard(facts, id, { gender: 'other' });
    case 'character_name':
      return aboutCard(facts, id, { name: 'a name' });
    default:
      throw new Error(`no rule says which lines the question ${question satisfies never} is about`);
  }
}

/** The card, and the lines touched by the change that gives its empty field the answer. */
function aboutCard(facts: CheckFacts, id: string, answer: Record<string, string>): About {
  const { sourceName: designation } = one(facts.characters, id);
  const change = { before: null, after: answer, humanBefore: [] };
  return { designation, touches: touchesOf(change, changedCard(facts, id)) };
}

function changedCard({ characters, terms, narrators }: CheckFacts, id: string): ChangedFact {
  const cards = characters.map((card) => ({ ...card, source: card.sourceName }));
  const titles = terms.filter(
    ({ termKind, bearers }) =>
      termKind === 'person' && bearers.some(({ characterId }) => characterId === id),
  );
  const names = titles.length > 0 ? cards.flatMap((card) => namesOf(card)) : [];
  return {
    fact: 'character',
    card: one(cards, id),
    others: cards.filter((card) => card.id !== id),
    titles: titles.map((title) => {
      const otherTerms = terms.filter((term) => term.id !== title.id).map(({ source }) => source);
      return { source: title.source, others: [...names, ...otherTerms] };
    }),
    narrated: narrators.filter(({ characterId }) => characterId === id).map((row) => row.sceneId),
  };
}

function one<Row extends { id: string }>(rows: readonly Row[], id: string): Row {
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined) {
    throw new Error('a question is about something that is not among the facts read');
  }
  return row;
}
