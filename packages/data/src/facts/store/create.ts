import { and, eq, inArray, sql } from 'drizzle-orm';
import type { PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import type { Transaction } from '../../database/index.ts';
import {
  addresses,
  addressTranslations,
  characters,
  characterTranslations,
  facts,
  projectLanguages,
  projects,
  terms,
  termTranslations,
} from '../../database/index.ts';
import {
  CARD_LANGUAGE_FIELDS,
  CARD_ORIGINAL_FIELDS,
  checkedFacts,
  refusalBeside,
  TERM_LANGUAGE_FIELDS,
  TERM_ORIGINAL_FIELDS,
} from '../tools/checked-facts.ts';
import type { FactsCreated, NewFacts } from '../types/facts.ts';

/**
 * How long a write of facts waits for a lock another transaction holds, before it gives up with
 * PostgreSQL's error 55P03. Without a limit, a transaction that holds the project and never ends
 * would hold the write for ever, with nothing on the screen.
 */
export const FACTS_LOCK_WAIT_LIMIT_MS = 5000;

// A statement takes at most 65,535 values: a row of the widest table here has under 10.
const ROWS_PER_STATEMENT = 1000;

/**
 * Makes the facts and raises the version of the project's facts by one. They are all made or none
 * is: every refusal is decided before the first of them is written, and a fact that is there is
 * never changed by a new one.
 *
 * Each wait for a lock is limited from here to the end of the transaction, the caller's own later
 * statements included: the limit is not put back. A lock not had in time, like every error, passes
 * as it came and leaves the transaction aborted: the caller can only roll it back.
 */
export async function createFactsIn(
  transaction: Transaction,
  newFacts: NewFacts,
): Promise<FactsCreated> {
  // Copied before any wait: a caller that changes its facts meanwhile changes nothing here.
  const checked = checkedFacts(newFacts);
  if (checked.kind === 'refused') {
    return checked;
  }
  const asked = checked.facts;
  // The command refuses a bound parameter: its text is built from the constant alone.
  await transaction.execute(sql.raw(`set local lock_timeout = ${FACTS_LOCK_WAIT_LIMIT_MS}`));
  if (!(await lockProject(transaction, asked))) {
    return { kind: 'refused', reason: 'project_not_found', issues: [] };
  }
  if (!(await hasLanguage(transaction, asked))) {
    return { kind: 'refused', reason: 'language_not_in_project', issues: [] };
  }
  // Read only now, under the project's lock: before it, facts still on their way would not be seen.
  const refusal = refusalBeside(asked, await storedBeside(transaction, asked));
  if (refusal !== null) {
    return refusal;
  }
  await insertOriginals(transaction, asked);
  await insertTranslations(transaction, asked);
  return { kind: 'created', version: await raiseVersion(transaction, asked) };
}

/**
 * Locks the project until the transaction ends: two writes of its facts take turns. The lock
 * leaves the key alone, so rows that name the project are still written meanwhile. False when
 * there is no such project.
 */
export async function lockProject(
  transaction: Transaction,
  { projectId }: Pick<NewFacts, 'projectId'>,
): Promise<boolean> {
  const locked = await transaction
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('no key update');
  return locked.length > 0;
}

export async function hasLanguage(
  transaction: Transaction,
  { projectId, language }: Pick<NewFacts, 'projectId' | 'language'>,
): Promise<boolean> {
  const found = await transaction
    .select({ language: projectLanguages.language })
    .from(projectLanguages)
    .where(and(eq(projectLanguages.projectId, projectId), eq(projectLanguages.language, language)));
  return found.length > 0;
}

/** Whether every id is that of a card of the project. */
export async function hasCards(
  transaction: Transaction,
  projectId: string,
  ids: readonly string[],
): Promise<boolean> {
  const cards = await transaction
    .select({ id: characters.id })
    .from(characters)
    .where(and(eq(characters.projectId, projectId), inArray(characters.id, [...ids])));
  return cards.length === new Set(ids).size;
}

/** What the new facts may not repeat, and the cards a voice of theirs may name. */
async function storedBeside(transaction: Transaction, asked: NewFacts) {
  const { projectId } = asked;
  const ids = [...asked.characters, ...asked.terms, ...asked.addresses].map(({ id }) => id);
  // One parameter for the whole list: a parameter for each id would be more than a statement takes.
  const present = await transaction
    .select({ id: facts.id })
    .from(facts)
    .where(sql`${facts.id} = any(${sql.param(ids)}::uuid[])`);
  const cards = await transaction
    .select({ id: characters.id, sourceName: characters.sourceName })
    .from(characters)
    .where(eq(characters.projectId, projectId));
  const voices = await transaction
    .select({ voice: sql<string>`coalesce(${addresses.speakerId}::text, ${addresses.lineKind})` })
    .from(addresses)
    .where(eq(addresses.projectId, projectId));
  return {
    ids: present.map(({ id }) => id),
    characters: cards,
    voices: voices.map(({ voice }) => voice),
  };
}

/** Writes the head row of each fact and what the original says of it. */
async function insertOriginals(transaction: Transaction, asked: NewFacts): Promise<void> {
  const { projectId } = asked;
  const heads = [
    ...asked.characters.map(({ id }) => ({ id, projectId, kind: 'character' as const })),
    ...asked.terms.map(({ id }) => ({ id, projectId, kind: 'term' as const })),
    ...asked.addresses.map(({ id }) => ({ id, projectId, kind: 'address' as const })),
  ];
  await insertRows(transaction, facts, heads);
  const cards = asked.characters.map((card) => {
    const { id, sourceName, aliases, gender, description } = card;
    const humanFields = CARD_ORIGINAL_FIELDS.filter((field) => card.humanFields.includes(field));
    return { id, projectId, sourceName, aliases, gender, description, humanFields };
  });
  await insertRows(transaction, characters, cards);
  const words = asked.terms.map((term) => {
    const { id, source, termKind } = term;
    const humanFields = TERM_ORIGINAL_FIELDS.filter((field) => term.humanFields.includes(field));
    return { id, projectId, source, termKind, humanFields };
  });
  await insertRows(transaction, terms, words);
  // After the cards, which they name.
  const voices = asked.addresses.map(({ id, voice }) => ({ id, projectId, ...voice }));
  await insertRows(transaction, addresses, voices);
}

/**
 * Writes what the language says of each fact. A fact it says nothing of has no row in it, unless a
 * human left it so: his mark is in the row.
 */
async function insertTranslations(transaction: Transaction, asked: NewFacts): Promise<void> {
  const { projectId, language } = asked;
  const cards = asked.characters.flatMap((card) => {
    const { id: characterId, name, manner, note } = card;
    const humanFields = CARD_LANGUAGE_FIELDS.filter((field) => card.humanFields.includes(field));
    const isSaid = [name, manner, note].some((text) => text !== null) || humanFields.length > 0;
    return isSaid ? [{ projectId, characterId, language, name, manner, note, humanFields }] : [];
  });
  await insertRows(transaction, characterTranslations, cards);
  const words = asked.terms.flatMap((term) => {
    const { id: termId, target, forbidden, note } = term;
    const humanFields = TERM_LANGUAGE_FIELDS.filter((field) => term.humanFields.includes(field));
    const isSaid = target !== null || note !== null || forbidden.length > 0;
    const row = { projectId, termId, language, target, forbidden, note, humanFields };
    return isSaid || humanFields.length > 0 ? [row] : [];
  });
  await insertRows(transaction, termTranslations, words);
  const forms = asked.addresses.map(({ id: addressId, form, quote, humanFields }) => {
    return { projectId, addressId, language, form, quote, humanFields };
  });
  await insertRows(transaction, addressTranslations, forms);
}

/** Inserts the rows, as many statements as they need; no row, no statement. */
export async function insertRows<Table extends PgTable>(
  transaction: Transaction,
  table: Table,
  rows: readonly PgInsertValue<Table>[],
): Promise<void> {
  for (let start = 0; start < rows.length; start += ROWS_PER_STATEMENT) {
    await transaction.insert(table).values(rows.slice(start, start + ROWS_PER_STATEMENT));
  }
}

/** Raises the version of the project's facts by one: what it is since. */
export async function raiseVersion(
  transaction: Transaction,
  { projectId }: Pick<NewFacts, 'projectId'>,
): Promise<number> {
  const [raised] = await transaction
    .update(projects)
    .set({ factsVersion: sql`${projects.factsVersion} + 1` })
    .where(eq(projects.id, projectId))
    .returning({ version: projects.factsVersion });
  if (raised === undefined) {
    throw new Error('the project whose facts were written is not there');
  }
  return raised.version;
}
