import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openExistingLocalDatabase } from '@mythori/data/database/index.ts';
import { readFacts } from '@mythori/data/facts/index.ts';
import { writeTranslation } from '@mythori/data/line-write/index.ts';
import { listScenes, readSceneLines } from '@mythori/data/lines/index.ts';
import { importFacts, importLines } from '@mythori/data/project-import/index.ts';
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

type Read = Extract<Awaited<ReturnType<typeof readEarlierProject>>, { kind: 'read' }>;

const isWindows = process.platform === 'win32';

/** Opens the folder as Mythori has it, for the work, and closes it. */
async function onDatabase<T>(
  dataFolder: string,
  work: (database: {
    db: Parameters<typeof listProjects>[0];
    userId: string;
    workspaceId: string;
  }) => Promise<T>,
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
    return await work({ db, ...account });
  } finally {
    await close();
  }
}

/** The facts of the project of the name in its one language; null when there is no such project. */
function factsOf(dataFolder: string, name: string) {
  return onDatabase(dataFolder, async ({ db, workspaceId }) => {
    const projects = await listProjects(db, workspaceId);
    const project = projects.find((one) => one.name === name);
    const [language = ''] = project?.targetLanguages ?? [];
    return project === undefined ? null : await readFacts(db, project.id, language);
  });
}

function projectNames(dataFolder: string): Promise<string[]> {
  return onDatabase(dataFolder, async ({ db, workspaceId }) => {
    const projects = await listProjects(db, workspaceId);
    return projects.map((project) => project.name);
  });
}

/** Writes another translation of the first line of the project's first scene, as a human does. */
function editFirstLine(dataFolder: string, name: string): Promise<void> {
  return onDatabase(dataFolder, async ({ db, userId, workspaceId }) => {
    const projects = await listProjects(db, workspaceId);
    const project = projects.find((one) => one.name === name);
    const [language = ''] = project?.targetLanguages ?? [];
    const projectId = project?.id ?? '';
    const [scene] = await listScenes(db, projectId, language);
    const window = { projectId, sceneId: scene?.id ?? '', language, from: 0, to: 1 };
    const [line] = await readSceneLines(db, window);
    if (line === undefined) {
      throw new Error(`the project ${name} has no line`);
    }
    const written = await writeTranslation(db, {
      projectId,
      lineId: line.id,
      language,
      text: 'EDITED TEXT',
      expected: { seq: line.translation?.seq ?? null, sourceRevision: line.sourceRevision },
      source: { changedBy: 'human', authorId: userId },
    });
    expect(written.kind).toBe('written');
  });
}

/** A row of the table with any spaces between its words and its two numbers. */
function row(what: string, inFile: number, inDatabase: number): RegExp {
  return new RegExp(`^${what} +${inFile} +${inDatabase}$`, 'm');
}

const DIGESTS =
  /^The digests of what was read: lines [0-9a-f]{64}, characters, terms and forms of address [0-9a-f]{64}\.$/m;

const FACTS_IMPORTED = 'Its characters, terms and forms of address were imported.';
const FACTS_STAND =
  'Its characters, terms and forms of address were imported before, and nothing of them was changed.';

// One of the three has no source, so it is left out. The other two write a character's name
// otherwise than its card: the facts have them as they are, and the names of a prompt do not.
const MORE_TERMS = `insert into app_glossary (project_id, source, target, forbidden) values
  ('${FIRST_PROJECT}', ' ', 'nichts', '[]'),
  ('${FIRST_PROJECT}', 'Ann', 'Anja', '["Änne"]'),
  ('${FIRST_PROJECT}', 'boat of Ann', 'Boot der Änni', '[]');`;

/** A card the earlier program left with nothing in it, its name included. */
const EMPTY_CARD = `insert into app_characters
  (project_id, id, aliases, name_target, gender, profile, locked_fields) values
  ('${FIRST_PROJECT}', '', '[""]', null, null, '{}', '[]');`;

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
    changeFile(file, DESCRIBED_WINDOWS + MORE_TERMS + EMPTY_CARD);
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
      expect(ofFirst).toMatch(row('Characters', 3, 2));
      expect(ofFirst).toContain('1 left out: they have no name');
      expect(ofFirst).toMatch(row('Terms', 5, 4));
      expect(ofFirst).toMatch(
        /^Terms .*\n {3}1 left out: they do not say what they translate\nForms of address /m,
      );
      expect(ofFirst).toContain('proposals nobody accepted 2');
      expect(ofFirst).toContain(FACTS_IMPORTED);
      // One is towards one person alone, and a human set it.
      expect(ofFirst).toMatch(row('Forms of address', 3, 2));
      expect(ofFirst).toMatch(row('Forms of address set by a human', 1, 0));
      expect(ofFirst.match(/1 left out: they are towards one person alone/g)).toHaveLength(2);
      expect(ofFirst).toMatch(DIGESTS);
      expect(ofFirst).toContain('Lines a human approved and a model changed last: 1.');
      expect(ofFirst).toContain('The model services and their keys stay in the file');
      expect(ofSecond).toMatch(/^imported\./);
      // The second project has no adapter, so no window shows its line.
      expect(ofSecond).toMatch(row('Places that show text', 0, 1));
      expect(ofSecond).toContain('1 more: made for kinds of lines the adapter has no window for');
      expect(ofSecond).toMatch(row('Forms of address set by a human', 1, 1));

      const names = await onDatabase(dataFolder, async ({ db, workspaceId }) => {
        const projects = await listProjects(db, workspaceId);
        return Promise.all(
          projects.map(async ({ id, name, targetLanguages: [language = ''] }) => [
            name,
            (await readPromptNames(db, id, language)).map((promptName) => promptName.source),
          ]),
        );
      });
      // The empty card is among them as the file has it: no request lists a name that is empty.
      expect(names).toEqual([
        ['First', ['', 'Ann', 'Bea', 'lighthouse', 'harbour', 'Ann']],
        ['Second', ['Bob', 'pier']],
      ]);
      const terms = (await factsOf(dataFolder, 'First'))?.terms ?? [];
      const ofAnn = terms.filter(({ source }) => source.includes('Ann'));
      expect(ofAnn.map(({ source, target }) => [source, target])).toEqual([
        ['Ann', 'Anja'],
        ['boat of Ann', 'Boot der Änni'],
      ]);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test('says of both that they are there, part by part, with the same numbers', () => {
    expect(second).toMatchObject({ exitCode: 0, faults: '' });
    const heads =
      / already imported\. The names a request to the translator lists were taken from the file again\.\n/g;
    expect(second.said.match(heads)).toHaveLength(2);
    expect(second.said.split(FACTS_STAND)).toHaveLength(3);
    const asFirst = second.said
      .replaceAll(heads, ' imported.\n')
      .replaceAll(FACTS_STAND, FACTS_IMPORTED);
    expect(asFirst).toBe(first.said);
  });

  test(
    'takes the names of a project that is there from the file again, and leaves its facts',
    async () => {
      changeFile(file, `update app_glossary set target = 'Pharos' where source = 'lighthouse';`);
      const run = await importFirst();
      expect(run).toMatchObject({ exitCode: 0, faults: '' });
      expect(run.said).toContain(
        'Its characters, terms and forms of address were imported before from other contents of the file',
      );
      const targets = await onDatabase(dataFolder, async ({ db, workspaceId }) => {
        const [project] = await listProjects(db, workspaceId);
        const names = await readPromptNames(db, project?.id ?? '', 'ru');
        return names.map((name) => name.target);
      });
      expect(targets).toContain('Pharos');
      const facts = await factsOf(dataFolder, 'First');
      const lighthouse = facts?.terms.find((term) => term.source === 'lighthouse');
      expect(lighthouse?.target).toBe('Leuchtturm');
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'changes nothing of lines that were imported before from other contents, and says so',
    async () => {
      changeFile(file, `update app_lines set source = 'Snow.' where uid = 'l2';`);
      try {
        const run = await importFirst();
        expect(run).toMatchObject({ exitCode: 0, faults: '' });
        expect(run.said).toContain('Its lines in the file are not those it was imported from');
      } finally {
        changeFile(file, `update app_lines set source = 'Rain.' where uid = 'l2';`);
      }
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  /** Has the next reading of the file give what `change` makes of it. */
  async function changeNextRead(change: (read: Read) => Read): Promise<void> {
    const actual = await vi.importActual<{ readEarlierProject: typeof readEarlierProject }>(
      '@mythori/machine/src/earlier-projects/index.ts',
    );
    vi.mocked(readEarlierProject).mockImplementationOnce(async (...args) => {
      const read = await actual.readEarlierProject(...args);
      return read.kind === 'read' ? change(read) : read;
    });
  }

  test(
    'leaves nothing of a project whose lines are not as many as in the file',
    async () => {
      renewProjects('Miscounted', 3000);
      await changeNextRead((read) => {
        return { ...read, counts: { ...read.counts, scenes: read.counts.scenes + 1 } };
      });
      const run = await importFirst();
      expect(run.exitCode).toBe(1);
      expect(run.said).toContain('nothing of it was kept');
      expect(run.said).toMatch(row('Scenes', 3, 2));
      expect(await projectNames(dataFolder)).not.toContain('Miscounted');
      expect(importFacts).not.toHaveBeenCalled();
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'keeps the lines of a project whose terms are not as many as in the file, and none of its facts',
    async () => {
      renewProjects('Terms miscounted', 3100);
      await changeNextRead((read) => {
        return { ...read, counts: { ...read.counts, terms: read.counts.terms + 1 } };
      });
      const run = await importFirst();
      expect(run.exitCode).toBe(1);
      expect(run.said).toContain(`Project ${FIRST_PROJECT}: imported.`);
      expect(run.said).toContain('Their numbers differ from those of the file');
      expect(run.said).toMatch(row('Lines', 3, 3));
      expect(run.said).toMatch(row('Terms', 6, 4));
      const facts = await factsOf(dataFolder, 'Terms miscounted');
      expect(facts).toEqual({ version: 0, characters: [], terms: [], addresses: [] });
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  /** Imports the lines of a new project, whose facts are refused for a name two characters have. */
  async function importLinesAlone(name: string, createdAt: number) {
    renewProjects(name, createdAt);
    await changeNextRead((read) => {
      const [character, ...others] = read.facts.characters;
      if (character === undefined) {
        throw new Error('the project has no character');
      }
      const characters = [character, { ...character, key: 'another' }, ...others];
      return { ...read, facts: { ...read.facts, characters } };
    });
    return await importFirst();
  }

  test(
    'keeps the lines of a project whose facts are refused, says why, and brings the facts later',
    async () => {
      const refused = await importLinesAlone('Refused facts', 3200);
      expect(refused.exitCode).toBe(1);
      expect(refused.said).toContain(`Project ${FIRST_PROJECT}: imported.`);
      expect(refused.said).toMatch(row('Lines', 3, 3));
      expect(refused.said).not.toMatch(/^Characters /m);
      expect(refused.faults).toMatch(
        /were not imported\. What stands in the way:\n {3}characters\.1/,
      );
      expect(await factsOf(dataFolder, 'Refused facts')).toMatchObject({ version: 0 });

      const later = await importFirst();
      expect(later).toMatchObject({ exitCode: 0, faults: '' });
      expect(later.said).toContain('already imported.');
      expect(later.said).toContain(FACTS_IMPORTED);
      const facts = await factsOf(dataFolder, 'Refused facts');
      expect(facts?.characters.map(({ sourceName }) => sourceName)).toEqual(['Ann', 'Bea']);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'brings the facts of a project whose lines were changed in Mythori since',
    async () => {
      await importLinesAlone('Worked on', 3300);
      await editFirstLine(dataFolder, 'Worked on');
      const run = await importFirst();
      expect(run).toMatchObject({ exitCode: 0, faults: '' });
      expect(run.said).toMatch(row('Versions', 4, 5));
      expect(run.said).toContain('where their numbers differ, the project was changed in Mythori');
      expect(run.said).toContain(FACTS_IMPORTED);
      expect((await factsOf(dataFolder, 'Worked on'))?.terms).toHaveLength(4);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'brings the facts of a project whose lines changed in the file since, and says that they did',
    async () => {
      await importLinesAlone('Changed in the file', 3400);
      changeFile(file, `update app_lines set source = 'Snow.' where uid = 'l2';`);
      try {
        const run = await importFirst();
        expect(run).toMatchObject({ exitCode: 0, faults: '' });
        expect(run.said).toContain('Its lines in the file are not those it was imported from');
        expect(run.said).toContain(FACTS_IMPORTED);
        expect((await factsOf(dataFolder, 'Changed in the file'))?.terms).toHaveLength(4);
      } finally {
        changeFile(file, `update app_lines set source = 'Rain.' where uid = 'l2';`);
      }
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
    'keeps the lines at a stop that comes while the facts are written, and says what is not there',
    async () => {
      renewProjects('Stopped at the facts', 4100);
      const stop = new AbortController();
      const actual = await vi.importActual<{ importFacts: typeof importFacts }>(
        '@mythori/data/project-import/index.ts',
      );
      vi.mocked(importFacts).mockImplementationOnce(async (db, ...rest) => {
        const outcome = await actual.importFacts(db, ...rest);
        stop.abort();
        // The import still works when the database is closed under it.
        await db.execute('select pg_sleep(60)');
        return outcome;
      });
      const run = await importFirst(stop.signal);
      expect(run.exitCode).toBe(1);
      expect(run.said).toContain(`Project ${FIRST_PROJECT}: imported.`);
      expect(run.said).toContain('Its characters, terms and forms of address were not imported.');
      expect(run.faults).toContain('its characters, terms and forms of address were not imported:');
      expect(run.faults).toContain('The import was stopped.');
      const facts = await factsOf(dataFolder, 'Stopped at the facts');
      expect(facts).toMatchObject({ version: 0, characters: [], terms: [], addresses: [] });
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
