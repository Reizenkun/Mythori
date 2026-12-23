import { randomUUIDv7 } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import {
  addresses,
  addressTranslations,
  characters,
  characterTranslations,
  factChanges,
  facts,
  projects,
  sceneNarrators,
  scenes,
  terms,
  termTranslations,
} from '../../database/index.ts';
import { isLockTimeout } from '../../line-write/index.ts';
import { bearerList } from '../tools/bearers.ts';
import { checkedChange } from '../tools/checked-change.ts';
import { formFields, formsAfter } from '../tools/term-forms.ts';
import type { AppliedChange, FactChange, FactChanged, FactWrite } from '../types/facts.ts';
import { areOfProject, readBearers, replaceBearers } from './bearers.ts';
import {
  FACTS_LOCK_WAIT_LIMIT_MS,
  hasCards,
  hasLanguage,
  lockProject,
  raiseVersion,
} from './create.ts';
import { settleDecisionsIn } from './decisions/decisions.ts';
import { recordTouchedIn } from './touched-lines.ts';

type Refusal = Extract<FactChanged, { kind: 'refused' }>['reason'];
type WriteOf<Fact extends FactWrite['fact']> = Extract<FactWrite, { fact: Fact }>;

/** A row of a fact as it is stored, with the names of its fields that a human set. */
type StoredRow = Record<string, unknown> & { humanFields: string[] };

/** What a change does to one row of its fact: never made for a row it leaves as it is. */
interface RowChange
  extends Pick<AppliedChange, 'factId' | 'language' | 'before' | 'after' | 'humanBefore'> {
  write: () => PromiseLike<unknown>;
}

/**
 * Makes the change in a transaction of its own: see changeFactIn. A lock not had in time is an
 * answer here, `project_busy`; every other error passes as it came.
 */
export async function changeFact(
  db: Database,
  change: FactChange,
): Promise<FactChanged | { kind: 'refused'; reason: 'project_busy' }> {
  // Checked and copied here too: a refusal known by now waits for no connection, and a caller
  // that changes its change during that wait changes nothing here.
  const asked = checkedChange(change);
  if (asked === null) {
    return refused('value_refused');
  }
  try {
    return await db.transaction((transaction) => changeFactIn(transaction, asked));
  } catch (error) {
    if (isLockTimeout(error)) {
      return { kind: 'refused', reason: 'project_busy' };
    }
    throw error;
  }
}

/**
 * Makes a human's change of one fact and raises the version of the project's facts by one. The
 * fields he sent become his, one whose value he only confirmed among them; the others keep their
 * values and their marks. The change is kept with what the fields held before it, and with the
 * lines it touches. Every refusal is decided before the first write.
 *
 * Each wait for a lock is limited from here to the end of the transaction, the caller's own later
 * statements included: the limit is not put back. A lock not had in time, like every error, passes
 * as it came and leaves the transaction aborted: the caller can only roll it back.
 */
export async function changeFactIn(
  transaction: Transaction,
  change: FactChange,
): Promise<FactChanged> {
  // Copied before any wait: a caller that changes its change meanwhile changes nothing here.
  const asked = checkedChange(change);
  if (asked === null) {
    return refused('value_refused');
  }
  // The command refuses a bound parameter: its text is built from the constant alone.
  await transaction.execute(sql.raw(`set local lock_timeout = ${FACTS_LOCK_WAIT_LIMIT_MS}`));
  if (!(await lockProject(transaction, asked))) {
    return refused('project_not_found');
  }
  // Read only now, under the project's lock, which every write of a fact takes: before it, a
  // change still on its way would not be seen, and its marks would be written over.
  const rows = await rowChanges(transaction, asked);
  if (typeof rows === 'string') {
    return refused(rows);
  }
  if (!(await hasLanguage(transaction, asked))) {
    return refused('language_not_in_project');
  }
  if (rows.length === 0) {
    return { kind: 'unchanged' };
  }
  const version = await raiseVersion(transaction, asked);
  for (const { write } of rows) {
    await write();
  }
  const changes = await keepChanges(transaction, asked, version, rows);
  const lines = await recordTouchedIn(transaction, asked.projectId, changes);
  // Last: which questions are answered is told by the facts as the change leaves them.
  const settled = await settleDecisionsIn(transaction, asked.projectId, version);
  return { kind: 'changed', version, changes, lines, settled };
}

function refused(reason: Refusal): FactChanged {
  return { kind: 'refused', reason };
}

/** What the change does to each row of its fact, or why what the project holds refuses it. */
function rowChanges(transaction: Transaction, asked: FactChange): Promise<RowChange[] | Refusal> {
  const { write } = asked;
  switch (write.fact) {
    case 'character':
      return cardChanges(transaction, asked, write);
    case 'term':
      return termChanges(transaction, asked, write);
    case 'address':
      return addressChanges(transaction, asked, write);
    case 'narrator':
      return narratorChanges(transaction, asked, write);
    default:
      return write satisfies never;
  }
}

async function cardChanges(
  transaction: Transaction,
  { projectId, language }: FactChange,
  { id, set }: WriteOf<'character'>,
): Promise<RowChange[] | Refusal> {
  const table = characterTranslations;
  const [card] = await transaction
    .select({ original: characters, ofLanguage: table })
    .from(characters)
    .leftJoin(table, and(eq(table.characterId, characters.id), eq(table.language, language)))
    .where(and(eq(characters.projectId, projectId), eq(characters.id, id)));
  if (card === undefined) {
    return 'not_found';
  }
  const { isRole, gender, description, ...translated } = set;
  // Of the card as the change leaves it: the change may name one of the two alone.
  const { isRole: wasRole, gender: hadGender } = card.original;
  const leftGender = gender === undefined ? hadGender : gender;
  if ((isRole ?? wasRole) && leftGender !== null) {
    return 'value_refused';
  }
  const original = rowChange(
    { factId: id, language: null },
    card.original,
    { isRole, gender, description },
    (values) => transaction.update(characters).set(values).where(eq(characters.id, id)),
  );
  const ofLanguage = rowChange({ factId: id, language }, card.ofLanguage, translated, (values) =>
    transaction
      .insert(table)
      .values({ projectId, characterId: id, language, ...values })
      .onConflictDoUpdate({ target: [table.characterId, table.language], set: values }),
  );
  return [...original, ...ofLanguage];
}

async function termChanges(
  transaction: Transaction,
  { projectId, language }: FactChange,
  { id, set }: WriteOf<'term'>,
): Promise<RowChange[] | Refusal> {
  const table = termTranslations;
  const [term] = await transaction
    .select({ original: terms, ofLanguage: table })
    .from(terms)
    .leftJoin(table, and(eq(table.termId, terms.id), eq(table.language, language)))
    .where(and(eq(terms.projectId, projectId), eq(terms.id, id)));
  if (term === undefined) {
    return 'not_found';
  }
  const { termKind, bearers: named, forms: sent, ...translated } = set;
  const bearers = named === undefined ? undefined : bearerList(named);
  if (bearers !== undefined && !(await areOfProject(transaction, projectId, bearers))) {
    return 'value_refused';
  }
  const held = bearerList(await readBearers(transaction, { projectId, termId: id }));
  const original = rowChange(
    { factId: id, language: null },
    { ...term.original, bearers: held },
    { termKind, bearers },
    async ({ bearers: after, ...values }) => {
      await transaction.update(terms).set(values).where(eq(terms.id, id));
      if (after !== undefined) {
        await replaceBearers(transaction, { projectId, termId: id }, after);
      }
    },
  );
  const { ofLanguage: row } = term;
  const forms = formsAfter(row?.forms, sent);
  const ofLanguage = rowChange(
    { factId: id, language },
    row === null ? null : { ...row, ...formFields(row.forms) },
    { ...translated, ...formFields(sent) },
    ({ target, note, humanFields }) => {
      const values = { target, forms, note, humanFields };
      return transaction
        .insert(table)
        .values({ projectId, termId: id, language, ...values })
        .onConflictDoUpdate({ target: [table.termId, table.language], set: values });
    },
  );
  return [...original, ...ofLanguage];
}

async function addressChanges(
  transaction: Transaction,
  { projectId, language }: FactChange,
  { id, set }: WriteOf<'address'>,
): Promise<RowChange[] | Refusal> {
  const table = addressTranslations;
  const [address] = await transaction
    .select({ id: addresses.id, ofLanguage: table })
    .from(addresses)
    .leftJoin(table, and(eq(table.addressId, addresses.id), eq(table.language, language)))
    .where(and(eq(addresses.projectId, projectId), eq(addresses.id, id)));
  if (address === undefined) {
    return 'not_found';
  }
  return rowChange({ factId: id, language }, address.ofLanguage, set, (values) =>
    transaction
      .insert(table)
      .values({ projectId, addressId: id, language, ...values })
      .onConflictDoUpdate({ target: [table.addressId, table.language], set: values }),
  );
}

/** The first word about a scene makes the fact, once every refusal is decided. */
async function narratorChanges(
  transaction: Transaction,
  { projectId }: FactChange,
  { sceneId, set }: WriteOf<'narrator'>,
): Promise<RowChange[] | Refusal> {
  const [scene] = await transaction
    .select({ factsVersion: projects.factsVersion, narrator: sceneNarrators })
    .from(scenes)
    .innerJoin(projects, eq(projects.id, scenes.projectId))
    .leftJoin(sceneNarrators, eq(sceneNarrators.sceneId, scenes.id))
    .where(and(eq(scenes.projectId, projectId), eq(scenes.id, sceneId)));
  if (scene === undefined) {
    return 'not_found';
  }
  const { factsVersion, narrator } = scene;
  if (factsVersion === 0) {
    return 'no_facts';
  }
  // Of the narrator as the change leaves him: the change may name one of the two alone.
  const { person = narrator?.person, characterId = narrator?.characterId } = set;
  const canStand =
    characterId === undefined ||
    characterId === null ||
    (person === 'first' && (await hasCards(transaction, projectId, [characterId])));
  if (!canStand) {
    return 'value_refused';
  }
  const factId = narrator?.id ?? randomUUIDv7();
  return rowChange({ factId, language: null }, narrator, set, async (values) => {
    if (narrator === null) {
      await transaction.insert(facts).values({ id: factId, projectId, kind: 'narrator' });
      await transaction
        .insert(sceneNarrators)
        .values({ id: factId, projectId, sceneId, ...values });
    } else {
      await transaction.update(sceneNarrators).set(values).where(eq(sceneNarrators.id, factId));
    }
  });
}

/**
 * The change of a row whose fields are to hold the values set and to be the human's, as a list of
 * one; an empty list when all of that is so already. A field of a model's is changed by the mark
 * alone when its value is the one set. `write` gets the changed fields alone, with the marks of the
 * row from then on. A row that is not there yet, null, holds nothing and has no mark.
 */
function rowChange<Fields extends object>(
  ofRow: Pick<RowChange, 'factId' | 'language'>,
  row: StoredRow | null,
  set: Fields,
  write: (values: Fields & { humanFields: string[] }) => PromiseLike<unknown>,
): RowChange[] {
  const held = (field: string): unknown => row?.[field] ?? null;
  const marks = row?.humanFields ?? [];
  const changed = Object.entries(set).filter(
    ([field, value]) =>
      value !== undefined && (!isDeepStrictEqual(value, held(field)) || !marks.includes(field)),
  );
  if (changed.length === 0) {
    return [];
  }
  const fields = changed.map(([field]) => field);
  const before = row === null ? null : Object.fromEntries(fields.map((name) => [name, held(name)]));
  const after = Object.fromEntries(changed);
  const humanFields = [...new Set([...marks, ...fields])];
  const values = { ...after, humanFields } as Fields & { humanFields: string[] };
  return [{ ...ofRow, before, after, humanBefore: marks, write: () => write(values) }];
}

/** Keeps what the change did to each row, under the version it made. */
async function keepChanges(
  transaction: Transaction,
  { projectId, reason, source, write: { fact } }: FactChange,
  version: number,
  rows: readonly RowChange[],
): Promise<AppliedChange[]> {
  const changes = rows.map(({ factId, language, before, after, humanBefore }) => {
    return { changeId: randomUUIDv7(), factId, fact, language, before, after, humanBefore };
  });
  await transaction.insert(factChanges).values(
    changes.map(({ changeId: id, factId, language, before, after }) => {
      return { id, projectId, version, factId, language, before, after, reason, ...source };
    }),
  );
  return changes;
}
