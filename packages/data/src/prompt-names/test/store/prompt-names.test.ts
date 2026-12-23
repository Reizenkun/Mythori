import { randomUUIDv7 } from 'node:crypto';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { projectLanguages, workspaces } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  insertTestProject,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { readPromptNames, replacePromptNames } from '../../store/prompt-names.ts';
import type { NamesTarget } from '../../types/prompt-names.ts';

const LANGUAGE = 'ko';
const OTHER_LANGUAGE = 'fr';
// More than one statement could carry: 65,535 values, nine for each name.
const MANY_NAMES = 8500;

const CHARACTER: PromptName = {
  kind: 'character',
  source: '灯台守',
  aliases: ['おじさん', '𠮷'],
  target: '등대지기',
  note: 'male; Говорит коротко.',
  mentionNote: 'male',
};
const TERM: PromptName = {
  kind: 'term',
  source: '港',
  aliases: [],
  target: null,
  note: null,
  mentionNote: null,
};

let database: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId, workspaceId } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A project of the test's own with two languages, as the target of names in the first. */
async function newTarget(): Promise<NamesTarget> {
  const projectId = await insertTestProject(db, { workspaceId, userId });
  const languages = [LANGUAGE, OTHER_LANGUAGE];
  await db
    .insert(projectLanguages)
    .values(languages.map((language) => ({ projectId, language, addedBy: userId })));
  return { workspaceId, projectId, language: LANGUAGE };
}

function namesOf({ projectId, language }: NamesTarget): Promise<PromptName[]> {
  return readPromptNames(db, projectId, language);
}

describe('the names of a project', () => {
  test('are none before they are written', async () => {
    expect(await namesOf(await newTarget())).toEqual([]);
  });

  test('are read as they were given, in their order', async () => {
    const target = await newTarget();
    const names = [TERM, CHARACTER, { ...TERM, source: '朝' }];
    expect(await replacePromptNames(db, target, names)).toEqual({ kind: 'replaced', count: 3 });
    expect(await namesOf(target)).toEqual(names);
  });

  test('are replaced whole, and those of another language and another project stay', async () => {
    const target = await newTarget();
    const inOtherLanguage = { ...target, language: OTHER_LANGUAGE };
    const ofOtherProject = await newTarget();
    for (const written of [target, inOtherLanguage, ofOtherProject]) {
      await replacePromptNames(db, written, [CHARACTER, TERM]);
    }
    const changed = { ...CHARACTER, target: '등대 아저씨' };
    expect(await replacePromptNames(db, target, [changed])).toEqual({ kind: 'replaced', count: 1 });
    expect(await namesOf(target)).toEqual([changed]);
    expect(await namesOf(inOtherLanguage)).toEqual([CHARACTER, TERM]);
    expect(await namesOf(ofOtherProject)).toEqual([CHARACTER, TERM]);
    expect(await replacePromptNames(db, target, [])).toEqual({ kind: 'replaced', count: 0 });
    expect(await namesOf(target)).toEqual([]);
  });

  test('are written when they are more than one statement takes', async () => {
    const target = await newTarget();
    const names = Array.from({ length: MANY_NAMES }, (_, n) => ({ ...TERM, source: `港${n}` }));
    const count = MANY_NAMES;
    expect(await replacePromptNames(db, target, names)).toEqual({ kind: 'replaced', count });
    expect(await namesOf(target)).toEqual(names);
  });

  test('are those of the call, whatever the caller changes before its end', async () => {
    const target = await newTarget();
    const asked = { ...target };
    const names = [{ ...CHARACTER, aliases: ['おじさん'] }];
    const replaced = replacePromptNames(db, asked, names);
    asked.language = OTHER_LANGUAGE;
    names[0]?.aliases.push('誰か');
    names.push(CHARACTER);
    expect(await replaced).toEqual({ kind: 'replaced', count: 1 });
    expect(await namesOf(target)).toEqual([{ ...CHARACTER, aliases: ['おじさん'] }]);
    expect(await namesOf({ ...target, language: OTHER_LANGUAGE })).toEqual([]);
  });
});

describe('names refused', () => {
  test('are told by their place, and the earlier ones stay', async () => {
    const target = await newTarget();
    await replacePromptNames(db, target, [CHARACTER]);
    const names = [TERM, { ...TERM, source: '\u0000' }, { ...TERM, aliases: null }];
    expect(await replacePromptNames(db, target, names)).toEqual({
      kind: 'refused',
      reason: 'names_refused',
      issues: [
        { path: '1.source', message: expect.stringContaining('null character') },
        { path: '2.aliases', message: expect.any(String) },
      ],
    });
    expect(await namesOf(target)).toEqual([CHARACTER]);
  });

  test('are for a project that is not there, or is of another workspace', async () => {
    const target = await newTarget();
    const otherWorkspace = randomUUIDv7();
    await db.insert(workspaces).values({ id: otherWorkspace, name: '', ownerId: userId });
    for (const change of [{ projectId: randomUUIDv7() }, { workspaceId: otherWorkspace }]) {
      const outcome = await replacePromptNames(db, { ...target, ...change }, [TERM]);
      expect(outcome).toEqual({ kind: 'refused', reason: 'not_found' });
    }
    expect(await namesOf(target)).toEqual([]);
  });

  test('are for a language the project does not have', async () => {
    const target = await newTarget();
    const outcome = await replacePromptNames(db, { ...target, language: 'de' }, [TERM]);
    expect(outcome).toEqual({ kind: 'refused', reason: 'language_not_in_project' });
  });
});
