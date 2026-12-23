import { readdir, readFile } from 'node:fs/promises';
import { join, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Every translation of a line is written through this part, but for the history a project is
// imported with: that holds only while no other file writes the two tables. So every file that
// names one is on a list here, and a new one stops at this test. Not read: a name put together
// when the program runs.

const REPOSITORY = fileURLToPath(new URL('../../../../../', import.meta.url));
const DATA = 'packages/data/src';
const SCHEMA_FILE = `${DATA}/database/store/schema/project/translations.ts`;
const TABLES_ENTRY = `${DATA}/database/index.ts`;

/** The files that write the two tables. A file on a list may be one that is still to come. */
const WRITERS = [`${DATA}/line-write/store/translation.ts`, `${DATA}/lines/store/history.ts`];
/** The files that name the tables and write neither. */
const READERS = [
  SCHEMA_FILE,
  TABLES_ENTRY,
  `${DATA}/lines/store/read.ts`,
  `${DATA}/lines/store/counts.ts`,
];

/** What both tables' names begin with, in the program and in SQL, in lower case. */
const TABLE_NAMES = ['linetranslation', 'line_translation'];
/** LINE_TRANSLATION_PATH in lower case: the path of a route, and no table. */
const ROUTE_PATH_NAME = 'line_translation_path';

const WRITES = [
  '.insert(',
  '.update(',
  '.delete(',
  'insert into',
  'delete from',
  'update line_translation',
];

/** Whether the text names one of the tables, in any letter case. */
function namesTable(text: string): boolean {
  const searched = text.toLowerCase().replaceAll(ROUTE_PATH_NAME, ' ');
  return TABLE_NAMES.some((name) => searched.includes(name));
}

function writesIn(text: string): string[] {
  const searched = text.toLowerCase();
  return WRITES.filter((write) => searched.includes(write));
}

/** The source folders that can reach the database: a folder that cannot be read is an error. */
async function sourceFolders(): Promise<string[]> {
  const folders = ['apps/backend/src'];
  for (const group of ['packages', 'tools']) {
    const entries = await readdir(join(REPOSITORY, group), { withFileTypes: true });
    const packages = entries.filter((entry) => entry.isDirectory());
    folders.push(...packages.map(({ name }) => `${group}/${name}/src`));
  }
  return folders;
}

function isProgramFile(path: string): boolean {
  const isTest = path.includes('/test/') || path.endsWith('.test.ts');
  return path.endsWith('.ts') && !isTest;
}

/** Every file of the program that names one of the tables, by its path in the repository. */
async function filesNamingTables(): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const folder of await sourceFolders()) {
    const names = await readdir(join(REPOSITORY, folder), { recursive: true });
    const paths = names.map((name) => posix.join(folder, name.replaceAll(sep, '/')));
    for (const path of paths.filter(isProgramFile)) {
      const text = await readFile(join(REPOSITORY, path), 'utf8');
      if (namesTable(text)) {
        found.set(path, text);
      }
    }
  }
  return found;
}

test('only the files listed here name the tables of translations, and the readers write neither', async () => {
  const found = await filesNamingTables();
  const paths = [...found.keys()];
  // A search in the wrong place finds nothing: these two always name the tables.
  expect(paths).toEqual(expect.arrayContaining([SCHEMA_FILE, TABLES_ENTRY]));
  const listed = [...WRITERS, ...READERS];
  expect(paths.filter((path) => !listed.includes(path))).toEqual([]);
  const writing = [...found]
    .filter(([path]) => READERS.includes(path) && path !== SCHEMA_FILE)
    .map(([path, text]) => ({ path, writes: writesIn(text) }))
    .filter(({ writes }) => writes.length > 0);
  expect(writing).toEqual([]);
});

test.each<[string, string, boolean]>([
  ["the program's name of a table", 'import { lineTranslations } from', true],
  ["a table's name in SQL", 'insert into LINE_TRANSLATION_VERSIONS', true],
  ["the route's path", 'put(LINE_TRANSLATION_PATH, edit)', false],
  [
    "the route's path beside a table",
    'put(LINE_TRANSLATION_PATH, () => db.update(lineTranslations))',
    true,
  ],
  ["the route's path beside a table in SQL", 'LINE_TRANSLATION_PATH line_translations', true],
])('a text with %s', (_, text, isFound) => {
  expect(namesTable(text)).toBe(isFound);
});
