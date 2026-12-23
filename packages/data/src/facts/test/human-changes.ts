import { randomUUIDv7 } from 'node:crypto';
import { expect } from 'vitest';
import type { TestDatabase } from '../../test-database/index.ts';
import { createFactsIn } from '../store/create.ts';
import type { FactChange, FactWrite } from '../types/facts.ts';
import { fullFacts, LANGUAGE, newProject } from './new-facts.ts';

/** A human's change in the first language; a field given takes the place of its own. */
export function humanChange(write: FactWrite, values: Partial<FactChange> = {}): FactChange {
  return {
    projectId: randomUUIDv7(),
    language: LANGUAGE,
    reason: 'edit',
    source: { changedBy: 'human', authorId: randomUUIDv7() },
    write,
    ...values,
  };
}

/** The id of the fact the write names. A narrator's names a scene in its place. */
export function idOf(write: FactWrite): string {
  if (write.fact === 'narrator') {
    throw new Error('the write names no fact, but a scene');
  }
  return write.id;
}

/** The ids of a project of the test's own and of its facts, one of each kind: version 1. */
interface ProjectFacts {
  projectId: string;
  cardId: string;
  termId: string;
  /** The form of address of the narration, which nobody speaks. */
  addressId: string;
}

/**
 * Makes the project with the facts, every field of them given. A human set the card's gender and
 * name and the term's forbidden words; the other fields are a model's.
 */
export async function projectWithFacts(database: TestDatabase): Promise<ProjectFacts> {
  const projectId = await newProject(database);
  const given = fullFacts(projectId);
  const [card, term, ofKind] = [given.characters[0], given.terms[0], given.addresses[1]];
  if (card === undefined || term === undefined || ofKind === undefined) {
    throw new Error('the facts of the test lack one of a kind');
  }
  term.humanFields = ['forbidden'];
  const outcome = await database.db.transaction((transaction) => createFactsIn(transaction, given));
  expect(outcome).toEqual({ kind: 'created', version: 1 });
  return { projectId, cardId: card.id, termId: term.id, addressId: ofKind.id };
}
