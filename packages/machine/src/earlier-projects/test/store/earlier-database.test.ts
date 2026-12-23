import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { temporaryFolder } from '../../../test-temporary-folder/index.ts';
import { openEarlier } from '../../store/earlier-database.ts';
import { countRows, listProjects, readRows } from '../../store/read-rows.ts';
import type { EarlierOpen } from '../../types/earlier.ts';
import {
  buildEarlierFile,
  FIRST_PROJECT,
  SECOND_PROJECT,
  SERVICE_MARKER,
  SERVICES_BEHIND_SCENES,
  SERVICES_TABLE,
} from '../earlier-file.ts';
import {
  bytesOfFile,
  closeOpenedFiles,
  messageOf,
  openedBytes,
  openedFile,
} from '../opened-file.ts';

const WRITE_VERSION_INDEX = 18;
const READ_VERSION_INDEX = 19;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await closeOpenedFiles();
});

type Refused = Extract<EarlierOpen, { kind: 'refused' }>;

function refusalOf(bytes: Uint8Array): Refused {
  const opened = openEarlier(bytes);
  if (opened.kind === 'opened') {
    opened.database.close();
    throw new Error('the bytes were opened, and a refusal was expected');
  }
  expect(opened.detail).not.toContain(SERVICE_MARKER);
  return opened;
}

/** The places where two runs of bytes of one length differ. */
function differences(one: Uint8Array, other: Uint8Array): number[] {
  expect(one.length).toBe(other.length);
  return [...one.keys()].filter((index) => one[index] !== other[index]);
}

describe('openEarlier', () => {
  const JOURNALS = [
    { journal: 'wal', version: 2, changed: [WRITE_VERSION_INDEX, READ_VERSION_INDEX] },
    { journal: 'delete', version: 1, changed: [] },
  ] as const;

  test.each(JOURNALS)(
    'opens a file of the journal $journal and changes nothing but the two bytes that name it',
    async (row) => {
      const file = join(await temporaryFolder(), 'app.db');
      buildEarlierFile(file, row.journal);
      const before = new Uint8Array(await readFile(file));
      expect(before[WRITE_VERSION_INDEX]).toBe(row.version);
      const bytes = before.slice();
      const opened = openEarlier(bytes);
      if (opened.kind === 'refused') {
        throw new Error(opened.detail);
      }
      const names = listProjects(opened.database).map((project) => project.name);
      opened.database.close();
      expect(names).toEqual(['First', 'Second']);
      expect(differences(before, bytes)).toEqual(row.changed);
      expect(new Uint8Array(await readFile(file))).toEqual(before);
    },
  );

  const OTHER_PAIRS = [
    [1, 2],
    [2, 1],
    [0, 0],
    [3, 3],
    [3, 1],
  ] as const;

  // SQLite itself opens three of these five.
  test.each(OTHER_PAIRS)(
    'refuses a head that tells the journals %i and %i',
    async (write, read) => {
      const bytes = await bytesOfFile();
      bytes[WRITE_VERSION_INDEX] = write;
      bytes[READ_VERSION_INDEX] = read;
      const refusal = refusalOf(bytes);
      expect(refusal.reason).toBe('not_this_format');
      expect(refusal.detail).toContain('its head names neither of the two journals');
      expect([bytes[WRITE_VERSION_INDEX], bytes[READ_VERSION_INDEX]]).toEqual([write, read]);
    },
  );

  test("tells half a file as damaged, with SQLite's own number", async () => {
    const bytes = await bytesOfFile();
    const refusal = refusalOf(bytes.slice(0, bytes.length / 2));
    expect(refusal.reason).toBe('not_this_format');
    expect(refusal.detail).toContain('SQLite error 11: database disk image is malformed');
  });

  test("tells what is no database, with SQLite's own number", () => {
    const refusal = refusalOf(new Uint8Array(5000).fill(1));
    expect(refusal.reason).toBe('not_this_format');
    expect(refusal.detail).toContain('SQLite error 26: file is not a database');
  });

  const MISSING = [
    {
      change: 'drop table app_translation_memory',
      named: 'SQLite error 1: no such table: app_translation_memory',
    },
    {
      change: 'alter table app_scenes drop column generated_title',
      named: 'SQLite error 1: no such column: generated_title',
    },
  ];

  test.each(MISSING)('names what the database lacks after: $change', async ({ change, named }) => {
    const refusal = refusalOf(await bytesOfFile(change));
    expect(refusal.reason).toBe('not_this_format');
    expect(refusal.detail).toContain(named);
  });

  test('tells a failure of another kind apart from another format', async () => {
    vi.spyOn(DatabaseSync.prototype, 'deserialize').mockImplementationOnce(() => {
      throw Object.assign(new Error('out of memory'), { code: 'ERR_SQLITE_ERROR', errcode: 7 });
    });
    const refusal = refusalOf(await bytesOfFile());
    expect(refusal.reason).toBe('read_failed');
    expect(refusal.detail).toContain('SQLite error 7: out of memory');
  });

  test("tells a failure that is not SQLite's by its own words", async () => {
    vi.spyOn(DatabaseSync.prototype, 'deserialize').mockImplementationOnce(() => {
      throw Object.assign(new Error('refused on purpose'), { code: 'ERR_INVALID_STATE' });
    });
    const refusal = refusalOf(await bytesOfFile());
    expect(refusal.reason).toBe('read_failed');
    expect(refusal.detail).toContain('(refused on purpose)');
  });

  test('closes the database it does not give', async () => {
    const close = vi.spyOn(DatabaseSync.prototype, 'close');
    const bytes = await bytesOfFile('drop table app_translation_memory');
    close.mockClear();
    refusalOf(bytes);
    expect(close).toHaveBeenCalledOnce();
  });

  test('names the Node it needs where a database cannot be read from memory', async () => {
    const bytes = await bytesOfFile();
    const before = bytes.slice();
    const descriptor = Object.getOwnPropertyDescriptor(DatabaseSync.prototype, 'deserialize');
    if (descriptor === undefined) {
      throw new Error('this Node reads no database from memory');
    }
    let refusal: Refused;
    try {
      Object.defineProperty(DatabaseSync.prototype, 'deserialize', { ...descriptor, value: null });
      refusal = refusalOf(bytes);
    } finally {
      Object.defineProperty(DatabaseSync.prototype, 'deserialize', descriptor);
    }
    expect(refusal.reason).toBe('cannot_know');
    expect(refusal.detail).toContain('run it with 24.16 or later');
    expect(bytes).toEqual(before);
  });
});

describe('the table of model services', () => {
  const REFUSED_READS = [
    { name: 'a column of it', query: `select api_key from ${SERVICES_TABLE}` },
    { name: 'the number of its rows', query: `select count(*) from ${SERVICES_TABLE}` },
    {
      name: 'a join with it',
      query: `select p.name from app_step_profiles s join ${SERVICES_TABLE} p on p.id = s.provider_id`,
    },
    { name: 'the list of the tables', query: 'select sql from sqlite_master' },
  ];

  test.each(REFUSED_READS)('is closed to a query of $name', async ({ query }) => {
    const database = await openedFile();
    const message = messageOf(() => database.prepare(query).all());
    expect(message).toMatch(/prohibited|not authorized/);
    expect(message).not.toContain(SERVICE_MARKER);
  });

  test('is closed to a view that has the name of an allowed table', async () => {
    const refusal = refusalOf(await bytesOfFile(SERVICES_BEHIND_SCENES));
    expect(refusal.reason).toBe('read_failed');
    expect(refusal.detail).toContain(`SQLite error 23: access to ${SERVICES_TABLE}.`);
  });

  test('gives nothing to any answer', async () => {
    // The marker does stand in the file, so its absence below says something.
    const bytes = await bytesOfFile();
    expect(Buffer.from(bytes).includes(SERVICE_MARKER)).toBe(true);
    const database = await openedFile();
    const answers = [
      listProjects(database),
      readRows(database, FIRST_PROJECT),
      readRows(database, SECOND_PROJECT),
      countRows(database, FIRST_PROJECT),
    ];
    expect(JSON.stringify(answers)).not.toContain(SERVICE_MARKER);
  });
});

describe('the opened database', () => {
  const REFUSED_ACTIONS = [
    { name: 'a new row', statement: `insert into app_run_events (channel) values ('x')` },
    { name: 'a change of a row', statement: `update app_projects set name = 'x'` },
    { name: 'a new table', statement: 'create table added (id integer)' },
    { name: 'a setting of the database', statement: 'pragma journal_mode = delete' },
    { name: 'another file', statement: `attach database ':memory:' as other` },
  ];

  test.each(REFUSED_ACTIONS)('refuses $name', async ({ statement }) => {
    const database = await openedFile();
    expect(messageOf(() => database.exec(statement))).toBe('not authorized');
  });

  // Three lines of a million letters: SQLite sorts about two million in memory and by default
  // the rest through a file of its own. Only on Windows is there no folder it falls back to.
  test.runIf(process.platform === 'win32')(
    'sorts long lines where no temporary file can be made',
    async () => {
      const bytes = await bytesOfFile(`update app_lines set source = printf('%.*c', 1000000, 'x')`);
      const database = openedBytes(bytes);
      const missing = join(await temporaryFolder(), 'missing');
      vi.stubEnv('TMP', missing);
      vi.stubEnv('TEMP', missing);
      const ordinary = new DatabaseSync(':memory:');
      try {
        // The same rows without the setting do need a file, so the answer below says something.
        ordinary.deserialize(bytes);
        const message = messageOf(() => readRows(ordinary, FIRST_PROJECT));
        expect(message).toBe('unable to open database file');
      } finally {
        ordinary.close();
      }
      const { lines } = readRows(database, FIRST_PROJECT);
      expect(lines.map((line) => line.uid)).toEqual(['l1', 'l2', 'l3']);
    },
  );
});
