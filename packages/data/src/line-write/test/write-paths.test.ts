import { readdir, readFile } from 'node:fs/promises';
import { join, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Every translation of a line is written through this part, but for the history a project is
// imported with: that holds only while no other file writes the two tables. So every file that
// names one is on a list here, and a new one stops at this test.
//
// Not seen: a name put together when the program runs; a table a listed file hands to a function of
// another file, which writes it under a name of its own; the migrations
// (packages/data/migrations), which lie outside the source folders and can write any table.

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
  `${DATA}/lines/store/placed-texts.ts`,
  `${DATA}/facts/store/changes-read.ts`,
  `${DATA}/facts/store/decisions/decision-counts.ts`,
  // It has PostgreSQL gather their statistics by `analyze`, which changes no row.
  `${DATA}/project-import/store/import-lines.ts`,
];

/** What both tables' names begin with, in the program and in SQL, in lower case. */
const TABLE_NAMES = ['linetranslation', 'line_translation'];
/** LINE_TRANSLATION_PATH in lower case: the path of a route, and no table. */
const ROUTE_PATH_NAME = 'line_translation_path';

/**
 * The words a write begins with, in drizzle and in SQL. A reader holds none of them anywhere, its
 * comments included: SQL has more ways to write a statement than a search for its form would know.
 */
const WRITE_WORDS = /\b(?:update|insert|delete|merge|truncate|copy)\b/g;

/** The endings of the files Node runs. */
const PROGRAM_EXTENSIONS = ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'];

/**
 * The search reads every source file of the repository, one after another: under a second alone,
 * but over vitest's 5 s in three runs beside other programs that held the whole processor.
 */
const REPOSITORY_SEARCH_TIMEOUT_MS = 120_000;

/** Whether the text names one of the tables, in any letter case. */
function namesTable(text: string): boolean {
  const searched = text.toLowerCase().replaceAll(ROUTE_PATH_NAME, ' ');
  return TABLE_NAMES.some((name) => searched.includes(name));
}

/** The words of a write the text holds, in any letter case. */
function writeWordsIn(text: string): string[] {
  return text.toLowerCase().match(WRITE_WORDS) ?? [];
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
  const isTest = path.includes('/test/');
  return !isTest && PROGRAM_EXTENSIONS.some((extension) => path.endsWith(extension));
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

test('only the files listed here name the tables of translations, and the readers write neither', {
  timeout: REPOSITORY_SEARCH_TIMEOUT_MS,
}, async () => {
  const found = await filesNamingTables();
  const paths = [...found.keys()];
  // A search in the wrong place finds nothing: these two always name the tables.
  expect(paths).toEqual(expect.arrayContaining([SCHEMA_FILE, TABLES_ENTRY]));
  const listed = [...WRITERS, ...READERS];
  expect(paths.filter((path) => !listed.includes(path))).toEqual([]);
  const writing = [...found]
    .filter(([path]) => READERS.includes(path))
    .map(([path, text]) => ({ path, words: writeWordsIn(text) }))
    .filter(({ words }) => words.length > 0);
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

test.each<[string, string, string]>([
  ['an update of a table given as a value', `update \${lineTranslations} set text`, 'update'],
  ['an update of a quoted name', 'sql`update "line_translations" set text`', 'update'],
  ['an update of the table only', 'update only line_translations set text', 'update'],
  ['an update of a name with its schema', 'update public.line_translations set text', 'update'],
  ['an insert broken over two lines', 'insert\n  into line_translations values', 'insert'],
  ['a delete in capitals', 'DELETE FROM line_translations', 'delete'],
  ['a merge', 'merge into line_translations using', 'merge'],
  ['a truncate', 'truncate line_translations', 'truncate'],
  ['a copy', 'copy line_translations from stdin', 'copy'],
  ["drizzle's update broken over two lines", 'db.update\n  (lineTranslations)', 'update'],
  ["drizzle's insert by a key", "db['insert'](lineTranslations)", 'insert'],
  ['a comment', '// This never makes an update.', 'update'],
])('a reader with %s is one that writes', (_, text, word) => {
  expect(writeWordsIn(text)).toEqual([word]);
});

test('a word that only holds one of them is no write', () => {
  const text = 'updatedAt, updated_at, onDelete, isInserted, copyOf, emerged, truncated';
  expect(writeWordsIn(text)).toEqual([]);
});

test('every file Node runs is read, but for the tests', () => {
  const files = ['a.ts', 'a.mts', 'a.cts', 'a.js', 'a.mjs', 'a.cjs'];
  const others = ['a.md', 'a.json', 'test/a.ts', 'test/store/a.mjs'];
  const paths = [...files, ...others].map((name) => `${DATA}/lines/${name}`);
  expect(paths.filter(isProgramFile)).toEqual(files.map((name) => `${DATA}/lines/${name}`));
});
