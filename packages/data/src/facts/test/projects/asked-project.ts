import { randomUUIDv7 } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { expect } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { decisionLines, decisions, projectLanguages, speakers } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { buildTestProject } from '../../../test-project/index.ts';
import { createFactsIn } from '../../store/create.ts';
import type { Found } from '../../types/decisions.ts';
import type { FactChange, FactWrite } from '../../types/facts.ts';
import { humanChange } from '../human-changes.ts';
import { LANGUAGE, newCharacter, newFacts, newTerm, OTHER_LANGUAGE } from '../new-facts.ts';

type Card = Extract<FactWrite, { fact: 'character' }>['set'];

const GUEST = '客';

/** Every question the facts of the project below leave open, with the lines each is about. */
function questionsOf(
  { cardId, guestId, sceneId }: Record<'cardId' | 'guestId' | 'sceneId', string>,
  lineIds: readonly string[],
) {
  const ofCard = { subject: { factId: cardId }, lineIds: lineIds.slice(0, 2) };
  const ofGuest = { subject: { speakerId: guestId }, lineIds: lineIds.slice(2) };
  const ofScene = { subject: { sceneId }, lineIds: lineIds.slice(1, 2) };
  return {
    gender: { question: 'character_gender', ...ofCard, language: null },
    name: { question: 'character_name', ...ofCard, language: LANGUAGE },
    otherName: { question: 'character_name', ...ofCard, language: OTHER_LANGUAGE },
    guest: { question: 'speaker_card', ...ofGuest, language: null },
    narrator: { question: 'scene_narrator', ...ofScene, language: null },
  } satisfies Record<string, Found>;
}

/**
 * A project of the test's own into two languages, with three lines and facts of version 1: a card
 * that says neither a gender nor a name, and a term. One of the two who speak has no card, and
 * nobody has said who narrates the scene.
 */
export async function askedProject(database: TestDatabase) {
  const { db, userId } = database;
  const lines = [{ speaker: 'ミナ' }, { source: 'ミナが来た。' }, { speaker: GUEST }];
  const built = await buildTestProject(db, database, { language: LANGUAGE, scenes: [lines] });
  const { id: projectId, scenes } = built;
  await db
    .insert(projectLanguages)
    .values({ projectId, language: OTHER_LANGUAGE, addedBy: userId });
  const [card, term] = [newCharacter({ sourceName: 'ミナ' }), newTerm({ target: '항구' })];
  const facts = newFacts(projectId, { characters: [card], terms: [term] });
  const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
  expect(made).toEqual({ kind: 'created', version: 1 });
  const [guest] = await db
    .select({ id: speakers.id })
    .from(speakers)
    .where(and(eq(speakers.projectId, projectId), eq(speakers.designation, GUEST)));
  const [scene] = scenes;
  if (guest === undefined || scene === undefined) {
    throw new Error('the project of the test lacks its guest or its scene');
  }
  const { id: sceneId, lineIds } = scene;
  const source = { changedBy: 'human', authorId: userId } as const;
  /** The user's change of a fact, sent with the first language when no other is given. */
  const changeOf = (write: FactWrite, language = LANGUAGE): FactChange =>
    humanChange(write, { projectId, source, language });
  return {
    projectId,
    cardId: card.id,
    termId: term.id,
    sceneId,
    lineIds,
    questions: questionsOf({ cardId: card.id, guestId: guest.id, sceneId }, lineIds),
    changeOf,
    cardChange: (set: Card, language = LANGUAGE): FactChange =>
      changeOf({ fact: 'character', id: card.id, set }, language),
  };
}

/** Every decision of the project as it is stored, with its lines. */
export async function storedDecisions(db: Database, projectId: string) {
  const rows = await db
    .select()
    .from(decisions)
    .where(eq(decisions.projectId, projectId))
    .orderBy(asc(decisions.id));
  const lines = await db
    .select()
    .from(decisionLines)
    .where(eq(decisionLines.projectId, projectId))
    .orderBy(asc(decisionLines.lineId));
  return rows.map((row) => {
    const ofRow = lines.filter(({ decisionId }) => decisionId === row.id);
    return { ...row, lineIds: ofRow.map(({ lineId }) => lineId) };
  });
}

/** Closes a question of the term as a human who keeps its two translations: the decision's id. */
export async function keepTerm(
  { db, userId }: TestDatabase,
  { projectId, termId, lineIds }: Awaited<ReturnType<typeof askedProject>>,
): Promise<string> {
  const id = randomUUIDv7();
  const asked = { question: 'term_translations', factId: termId, language: LANGUAGE } as const;
  const kept = { state: 'kept', closedAt: new Date(), closedBy: userId } as const;
  await db.insert(decisions).values({ id, projectId, ...asked, ...kept });
  await db
    .insert(decisionLines)
    .values(lineIds.slice(0, 1).map((lineId) => ({ projectId, decisionId: id, lineId })));
  return id;
}
