import { randomUUIDv7 } from 'node:crypto';
import type { PlaceRules, RulesByPlace } from '@mythori/shared/types/projects.ts';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { writeFirstLines } from '../../store/load.ts';
import { readPlaces, writePlaceRules } from '../../store/place-rules.ts';
import type { NewPlace } from '../../types/lines.ts';
import { emptyProject } from './new-rows.ts';

let database: TestDatabase | undefined;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A project with the places, each under its name with its window. */
async function projectWith(windows: Record<string, unknown>): Promise<string> {
  if (database === undefined) {
    throw new Error('the database is not open');
  }
  const project = await emptyProject(db, database);
  const places: NewPlace[] = Object.entries(windows).map(([name, window]) => {
    return { id: randomUUIDv7(), name, origin: 'adapter', window };
  });
  const load = { ...project, places, scenes: [], edges: [], entrySceneId: null, lines: [] };
  await db.transaction((transaction) => writeFirstLines(transaction, load));
  return project.projectId;
}

/** The rules of the project's places, by their names. */
async function rulesOf(projectId: string): Promise<Record<string, PlaceRules>> {
  const places = await readPlaces(db, projectId);
  return Object.fromEntries(places.map(({ name, rules }) => [name, rules]));
}

const MENU_RULES: PlaceRules = {
  forbiddenCharacters: ['#', '𠀋'],
  leadingDigitMeaning: null,
  capacity: { perMessage: { glyphs: 30 } },
  replacements: [{ character: '#', replacement: '＃', where: 'anywhere' }],
};

describe('readPlaces', () => {
  test('gives the places by name, with the line break of a window that names one', async () => {
    const projectId = await projectWith({
      talk: { lineBreak: '[br]' },
      menu: { lineBreak: null },
      plate: {},
      note: { lineBreak: { text: '[br]' } },
      sign: null,
    });
    const places = await readPlaces(db, projectId);
    expect(places.map(({ name, rules, lineBreak }) => [name, rules, lineBreak])).toEqual([
      ['menu', {}, null],
      ['note', {}, null],
      ['plate', {}, null],
      ['sign', {}, null],
      ['talk', {}, '[br]'],
    ]);
  });
});

describe('writePlaceRules', () => {
  test('writes the rules of the places named, and those of no other place or project', async () => {
    const projectId = await projectWith({ talk: null, menu: null, plate: null });
    const otherId = await projectWith({ talk: null, menu: null });
    const talk = { nameMayHoldSpace: false };
    expect(await writePlaceRules(db, projectId, { menu: MENU_RULES, talk })).toEqual({
      kind: 'written',
      places: 2,
    });
    expect(await rulesOf(projectId)).toEqual({ menu: MENU_RULES, talk, plate: {} });
    expect(await rulesOf(otherId)).toEqual({ menu: {}, talk: {} });
  });

  test('replaces the rules of a place whole, and leaves those of a place it does not name', async () => {
    const projectId = await projectWith({ talk: null, menu: null });
    await writePlaceRules(db, projectId, { menu: MENU_RULES, talk: MENU_RULES });
    await writePlaceRules(db, projectId, { menu: { joinRule: null } });
    expect(await rulesOf(projectId)).toEqual({ menu: { joinRule: null }, talk: MENU_RULES });
  });

  test('writes nothing when the project has no place of a name, and tells the names', async () => {
    const projectId = await projectWith({ talk: null });
    const rules = { sign: {}, talk: MENU_RULES, Talk: {} };
    expect(await writePlaceRules(db, projectId, rules)).toEqual({
      kind: 'refused',
      reason: 'unknown_places',
      names: ['sign', 'Talk'],
    });
    expect(await rulesOf(projectId)).toEqual({ talk: {} });
  });

  test('writes the rules as they were when it was called', async () => {
    const projectId = await projectWith({ talk: null, menu: null });
    const rules: RulesByPlace = { talk: { forbiddenCharacters: ['#'] } };
    const writing = writePlaceRules(db, projectId, rules);
    rules.talk?.forbiddenCharacters?.push('~');
    rules.menu = MENU_RULES;
    expect(await writing).toEqual({ kind: 'written', places: 1 });
    expect(await rulesOf(projectId)).toEqual({ talk: { forbiddenCharacters: ['#'] }, menu: {} });
  });
});
