import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openExistingLocalDatabase } from '@mythori/data/database/index.ts';
import { importLines } from '@mythori/data/project-import/index.ts';
import { listProjects } from '@mythori/data/projects/index.ts';
import { readPromptNames } from '@mythori/data/prompt-names/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { readEarlierProject } from '@mythori/machine/src/earlier-projects/index.ts';
import {
  buildEarlierFile,
  changeFile,
  FIRST_PROJECT,
  SECOND_PROJECT,
} from '@mythori/machine/src/earlier-projects/test/earlier-file.ts';
import { DESCRIBED_WINDOWS } from '@mythori/machine/src/earlier-projects/test/project-rows.ts';
import {
  removeTemporaryFolders,
  temporaryFolder,
} from '@mythori/machine/src/test-temporary-folder/index.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { toolRun } from '../tool-run.ts';

vi.mock('@mythori/data/project-import/index.ts', { spy: true });
vi.mock('@mythori/data/database/index.ts', { spy: true });
vi.mock('@mythori/machine/src/earlier-projects/index.ts', { spy: true });

afterEach(() => {
  vi.resetAllMocks();
});

const isWindows = process.platform === 'win32';

/** Opens the folder as Mythori has it, for the work, and closes it. */
async function onDatabase<T>(
  dataFolder: string,
  work: (database: { db: Parameters<typeof listProjects>[0]; workspaceId: string }) => Promise<T>,
): Promise<T> {
  const open = await openExistingLocalDatabase({
    dataFolder,
    onLog: () => {},
    bringForward: false,
  });
  if (open.kind !== 'opened') {
    throw new Error(`the data folder was not opened: ${open.kind}`);
  }
  const { db, account, close } = open.database;
  try {
    return await work({ db, workspaceId: account.workspaceId });
  } finally {
    await close();
  }
}

function projectNames(dataFolder: string): Promise<string[]> {
  return onDatabase(dataFolder, async ({ db, workspaceId }) => {
    const projects = await listProjects(db, workspaceId);
    return projects.map((project) => project.name);
  });
}

/** A row of the table with any spaces between its words and its two numbers. */
function row(what: string, inFile: number, inDatabase: number): RegExp {
  return new RegExp(`^${what} +${inFile} +${inDatabase}$`, 'm');
}

// Two of the three are left out of a prompt's names: one has no source, and one keeps a name of the
// character that a person said not to write.
const MORE_TERMS = `insert into app_glossary (project_id, source, target, forbidden) values
  ('${FIRST_PROJECT}', ' ', 'nichts', '[]'),
  ('${FIRST_PROJECT}', 'Ann', 'Anja', '["Änne"]'),
  ('${FIRST_PROJECT}', 'boat of Ann', 'Boot der Änni', '[]');`;

// The reader takes the file on Windows alone.
describe.runIf(isWindows)('the tool on a file of two projects', () => {
  let folder: string;
  let file: string;
  let dataFolder: string;
  let first: Awaited<ReturnType<typeof toolRun>>;
  let second: Awaited<ReturnType<typeof toolRun>>;

  beforeAll(async () => {
    folder = await temporaryFolder();
    file = join(folder, 'app.db');
    dataFolder = join(folder, 'data');
    buildEarlierFile(file);
    changeFile(file, DESCRIBED_WINDOWS + MORE_TERMS);
    const both = ['--project', FIRST_PROJECT, '--project', SECOND_PROJECT];
    first = await toolRun(['--from', file, ...both, '--new-data-folder', dataFolder]);
    second = await toolRun(['--from', file, ...both, '--data-folder', dataFolder]);
  }, 3 * TEST_DATABASE_TIMEOUT_MS);

  afterAll(removeTemporaryFolders);

  /** Makes of the file's projects others, which the database does not have, all of one name. */
  function renewProjects(name: string, createdAt: number): void {
    changeFile(file, `update app_projects set name = '${name}', created_at = ${createdAt};`);
  }

  function importFirst(signal?: AbortSignal): ReturnType<typeof toolRun> {
    const args = ['--from', file, '--project', FIRST_PROJECT, '--data-folder', dataFolder];
    return toolRun(args, signal);
  }

  test(
    'imports both into a new folder, and shows the numbers of both sides',
    async () => {
      expect(first).toMatchObject({ exitCode: 0, readerEnded: true, faults: '' });
      const [ofFirst = '', ofSecond = ''] = first.said.split(`Project ${SECOND_PROJECT}: `);
      expect(ofFirst).toContain(`Project ${FIRST_PROJECT}: imported.`);
      expect(ofFirst).toMatch(row('Lines', 3, 3));
      expect(ofFirst).toMatch(row('Closed lines', 1, 1));
      expect(ofFirst).toMatch(row('Translations', 2, 2));
      expect(ofFirst).toMatch(row('Versions', 4, 4));
      expect(ofFirst).toMatch(row('Lines changed last by a human', 1, 1));
      expect(ofFirst).toMatch(row('Characters', 2, 2));
      expect(ofFirst).toMatch(row('Terms', 5, 3));
      expect(ofFirst).toContain('1 left out: they do not say what they translate');
      expect(ofFirst).toContain(
        "1 left out: they write a character's name otherwise than its card",
      );
      expect(ofFirst).toContain('proposals nobody accepted 2');
      expect(ofFirst).toContain('forms of address 3, of them set by a human 1');
      expect(ofFirst).toContain('Lines a human approved and a model changed last: 1.');
      expect(ofFirst).toContain('The model services and their keys stay in the file');
      expect(ofSecond).toMatch(/^imported\./);
      // The second project has no adapter, so no window shows its line.
      expect(ofSecond).toMatch(row('Places that show text', 0, 1));
      expect(ofSecond).toContain('1 more: made for kinds of lines the adapter has no window for');

      const names = await onDatabase(dataFolder, async ({ db, workspaceId }) => {
        const projects = await listProjects(db, workspaceId);
        return Promise.all(
          projects.map(async ({ id, name, targetLanguages: [language = ''] }) => [
            name,
            (await readPromptNames(db, id, language)).map((promptName) => promptName.source),
          ]),
        );
      });
      expect(names).toEqual([
        ['First', ['Ann', 'Bea', 'lighthouse', 'harbour', 'Ann']],
        ['Second', ['Bob', 'pier']],
      ]);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test('says of both that they are there, with the same numbers', () => {
    expect(second).toMatchObject({ exitCode: 0, faults: '' });
    const heads = / imported\.| already imported\. Its names were taken from the file again\./g;
    expect(second.said.match(heads)).toHaveLength(2);
    expect(second.said).toContain('already imported.');
    expect(second.said.replaceAll(heads, '')).toBe(first.said.replaceAll(heads, ''));
  });

  test(
    'takes the names of a project that is there from the file again',
    async () => {
      changeFile(file, `update app_glossary set target = 'Pharos' where source = 'lighthouse';`);
      expect(await importFirst()).toMatchObject({ exitCode: 0 });
      const targets = await onDatabase(dataFolder, async ({ db, workspaceId }) => {
        const [project] = await listProjects(db, workspaceId);
        const names = await readPromptNames(db, project?.id ?? '', 'ru');
        return names.map((name) => name.target);
      });
      expect(targets).toContain('Pharos');
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'does not import a project again from other contents',
    async () => {
      changeFile(file, `update app_lines set source = 'Snow.' where uid = 'l2';`);
      try {
        const run = await importFirst();
        expect(run.exitCode).toBe(1);
        expect(run.said).toContain('not imported. It was imported before from other contents');
      } finally {
        changeFile(file, `update app_lines set source = 'Rain.' where uid = 'l2';`);
      }
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'leaves nothing of a project whose numbers are not those of the file',
    async () => {
      renewProjects('Miscounted', 3000);
      const actual = await vi.importActual<{ readEarlierProject: typeof readEarlierProject }>(
        '@mythori/machine/src/earlier-projects/index.ts',
      );
      vi.mocked(readEarlierProject).mockImplementationOnce(async (...args) => {
        const read = await actual.readEarlierProject(...args);
        return read.kind === 'read'
          ? { ...read, counts: { ...read.counts, terms: read.counts.terms + 1 } }
          : read;
      });
      const run = await importFirst();
      expect(run.exitCode).toBe(1);
      expect(run.said).toContain('nothing of it was kept');
      expect(run.said).toMatch(row('Terms', 6, 3));
      expect(await projectNames(dataFolder)).not.toContain('Miscounted');
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'closes the database at a stop, and keeps nothing of the project it was writing',
    async () => {
      renewProjects('Stopped', 4000);
      const stop = new AbortController();
      const actual = await vi.importActual<{ importLines: typeof importLines }>(
        '@mythori/data/project-import/index.ts',
      );
      vi.mocked(importLines).mockImplementationOnce(async (db, ...rest) => {
        const outcome = await actual.importLines(db, ...rest);
        stop.abort();
        // The import still works when the database is closed under it.
        await db.execute('select pg_sleep(60)');
        return outcome;
      });
      const run = await importFirst(stop.signal);
      expect(run).toMatchObject({ exitCode: 1, said: '' });
      expect(run.faults).toContain('The import was stopped.');
      expect(await projectNames(dataFolder)).not.toContain('Stopped');
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'closes the database when the reading throws',
    async () => {
      vi.mocked(readEarlierProject).mockRejectedValueOnce(new Error('the reader broke'));
      const run = await importFirst();
      expect(run).toMatchObject({ exitCode: 1, said: '', faults: 'the reader broke' });
      // A folder whose server still runs is not opened.
      expect(await projectNames(dataFolder)).toContain('First');
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'says that Mythori is running, before it reads the file',
    async () => {
      await onDatabase(dataFolder, async () => {
        const run = await importFirst();
        expect(run).toMatchObject({ exitCode: 1, said: '' });
        expect(run.faults).toBe(
          `Mythori is running on the data folder ${dataFolder}: close it and start again.`,
        );
      });
      expect(readEarlierProject).not.toHaveBeenCalled();
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test('says that the database is older, before it reads the file', async () => {
    vi.mocked(openExistingLocalDatabase).mockResolvedValueOnce({ kind: 'behind', pending: 1 });
    const run = await importFirst();
    expect(run).toMatchObject({ exitCode: 1, said: '' });
    expect(run.faults).toContain('open Mythori once, close it and start again');
    expect(readEarlierProject).not.toHaveBeenCalled();
  });

  test(
    'says which project the file does not hold, and imports the others',
    async () => {
      renewProjects('Beside a missing one', 5000);
      const args = [
        '--project',
        'missing',
        '--project',
        FIRST_PROJECT,
        '--data-folder',
        dataFolder,
      ];
      const run = await toolRun(['--from', file, ...args]);
      expect(run.exitCode).toBe(1);
      expect(run.faults).toContain('Project missing: not imported: the file holds no project');
      expect(run.said).toContain(`Project ${FIRST_PROJECT}: imported.`);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test('lists the projects of the file', async () => {
    const run = await toolRun(['--from', file, '--list']);
    expect(run).toMatchObject({ exitCode: 0, faults: '' });
    expect(run.said).toMatch(new RegExp(`^${FIRST_PROJECT} +3 lines +`, 'm'));
    expect(run.said).toMatch(new RegExp(`^${SECOND_PROJECT} +1 lines +`, 'm'));
  });
});

describe('a data folder that is not taken', () => {
  afterEach(removeTemporaryFolders);

  test('is one with no database: nothing is made in it', async () => {
    const dataFolder = await temporaryFolder();
    const args = ['--from', 'app.db', '--project', FIRST_PROJECT, '--data-folder', dataFolder];
    const run = await toolRun(args);
    expect(run).toMatchObject({ exitCode: 1, said: '' });
    expect(run.faults).toBe(
      `The folder ${dataFolder} holds no database of Mythori: check the path.`,
    );
    expect(await readdir(dataFolder)).toEqual([]);
  });

  test('is a new one where something is already', async () => {
    const path = await temporaryFolder();
    const args = ['--from', 'app.db', '--project', FIRST_PROJECT, '--new-data-folder', path];
    const run = await toolRun(args);
    expect(run).toMatchObject({ exitCode: 1, said: '' });
    expect(run.faults).toContain('there is something at this path already');
  });
});

test('a wrong argument is told with the usage', async () => {
  const run = await toolRun(['--list']);
  expect(run).toMatchObject({ exitCode: 2, said: '' });
  expect(run.faults).toContain('Usage:');
});
