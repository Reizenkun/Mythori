import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPlacedTranslations, readPlaces } from '@mythori/data/lines/index.ts';
import { importFacts } from '@mythori/data/project-import/index.ts';
import { listProjects } from '@mythori/data/projects/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import {
  buildEarlierFile,
  changeFile,
  FIRST_PROJECT,
} from '@mythori/machine/src/earlier-projects/test/earlier-file.ts';
import { DESCRIBED_WINDOWS } from '@mythori/machine/src/earlier-projects/test/project-rows.ts';
import {
  removeTemporaryFolders,
  temporaryFolder,
} from '@mythori/machine/src/test-temporary-folder/index.ts';
import type { RulesByPlace } from '@mythori/shared/types/projects.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { onDatabase } from '../on-database.ts';
import { toolRun } from '../tool-run.ts';

vi.mock('@mythori/data/lines/index.ts', { spy: true });
vi.mock('@mythori/data/project-import/index.ts', { spy: true });

afterEach(() => {
  vi.resetAllMocks();
});

/** The translated lines of the project stand in the first: "Hallo" and "Regen.". */
const RULES: RulesByPlace = {
  talk: {
    forbiddenCharacters: ['.'],
    capacity: { perMessage: { glyphs: 5 } },
    replacements: [{ character: '.', replacement: '。', where: 'anywhere' }],
  },
  menu: { capacity: { perMessage: { glyphs: null } } },
};

const COUNTED = [
  `Project ${FIRST_PROJECT}: the rules were written of these places: "talk", "menu".`,
  'Place "menu", ru: 0 translated lines',
  '   capacity: no limit',
  'Place "talk", ru: 2 translated lines',
  '   capacity: 5 glyphs',
  '   lines with a forbidden character: 1',
  '   lines over the capacity: 1',
  '   lines the replacements would change: 1; lines that would still break a rule: 1',
].join('\n');

const NOT_WRITTEN = `Project ${FIRST_PROJECT}: the rules of its places were not written`;

type ToolRun = Awaited<ReturnType<typeof toolRun>>;

// The reader takes the file on Windows alone.
describe.runIf(process.platform === 'win32')('the tool with a file of rules', () => {
  let folder: string;
  let dataFolder: string;
  let first: ToolRun;
  let second: ToolRun;

  /** Imports the first project of the file with the rules, into the folder the option names. */
  async function importWith(
    rules: RulesByPlace,
    { option = '--data-folder', signal }: { option?: string; signal?: AbortSignal } = {},
  ): Promise<ToolRun> {
    const rulesFile = join(folder, 'rules.json');
    await writeFile(rulesFile, JSON.stringify(rules));
    const from = ['--from', join(folder, 'app.db'), '--project', FIRST_PROJECT];
    return await toolRun([...from, option, dataFolder, '--rules', rulesFile], signal);
  }

  /** The rules of the project's places in the database, by their names. */
  function rulesInDatabase(): Promise<RulesByPlace> {
    return onDatabase(dataFolder, async ({ db, workspaceId }) => {
      const [project] = await listProjects(db, workspaceId);
      const places = await readPlaces(db, project?.id ?? '');
      return Object.fromEntries(places.map(({ name, rules }) => [name, rules]));
    });
  }

  beforeAll(async () => {
    folder = await temporaryFolder();
    dataFolder = join(folder, 'data');
    const file = join(folder, 'app.db');
    buildEarlierFile(file);
    changeFile(file, DESCRIBED_WINDOWS);
    first = await importWith(RULES, { option: '--new-data-folder' });
    second = await importWith(RULES);
  }, 3 * TEST_DATABASE_TIMEOUT_MS);

  afterAll(removeTemporaryFolders);

  test(
    'gives the places of a new project their rules, and counts its lines by them',
    async () => {
      expect(first).toMatchObject({ exitCode: 0, faults: '' });
      expect(first.said).toContain(`Project ${FIRST_PROJECT}: imported.`);
      expect(first.said.endsWith(COUNTED)).toBe(true);
      expect(await rulesInDatabase()).toEqual(RULES);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test('says the same of a project that was there', () => {
    expect(second).toMatchObject({ exitCode: 0, faults: '' });
    expect(second.said).toContain(`Project ${FIRST_PROJECT}: already imported.`);
    expect(second.said.endsWith(COUNTED)).toBe(true);
  });

  test(
    'writes no rule when the project has no place of a name, and tells the names it has',
    async () => {
      const run = await importWith({ sign: {}, talk: {} });
      expect(run.exitCode).toBe(1);
      expect(run.said).not.toContain('Place "talk"');
      expect(run.faults).toBe(
        `${NOT_WRITTEN}. Not among its places: "sign". Its places: "menu", "talk".`,
      );
      expect(await rulesInDatabase()).toEqual(RULES);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'keeps no rules when the lines cannot be counted by them',
    async () => {
      vi.mocked(readPlacedTranslations).mockRejectedValueOnce(new Error('the reading broke'));
      const run = await importWith({ talk: {} });
      expect(run).toMatchObject({ exitCode: 1, faults: `${NOT_WRITTEN}: the reading broke` });
      expect(await rulesInDatabase()).toEqual(RULES);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );

  test(
    'writes no rules after a stop that came while the facts were written, and says so',
    async () => {
      const stop = new AbortController();
      const actual = await vi.importActual<{ importFacts: typeof importFacts }>(
        '@mythori/data/project-import/index.ts',
      );
      vi.mocked(importFacts).mockImplementationOnce(async (...args) => {
        const outcome = await actual.importFacts(...args);
        stop.abort();
        return outcome;
      });
      const run = await importWith({ talk: {} }, { signal: stop.signal });
      expect(run.exitCode).toBe(1);
      expect(run.faults).toContain(`${NOT_WRITTEN}: the tool was stopped.`);
      expect(await rulesInDatabase()).toEqual(RULES);
    },
    TEST_DATABASE_TIMEOUT_MS,
  );
});

describe('before the data folder is made', () => {
  afterEach(removeTemporaryFolders);

  /** Runs the tool on a file of rules of the content, and says whether the data folder is there. */
  async function runInto(content: string, signal?: AbortSignal) {
    const folder = await temporaryFolder();
    const [dataFolder, rulesFile] = [join(folder, 'data'), join(folder, 'rules.json')];
    await writeFile(rulesFile, content);
    const args = ['--from', 'app.db', '--project', FIRST_PROJECT, '--new-data-folder', dataFolder];
    const run = await toolRun([...args, '--rules', rulesFile], signal);
    const isMade = await access(dataFolder).then(
      () => true,
      () => false,
    );
    return { ...run, isMade };
  }

  test('a wrong file of rules ends the run', async () => {
    const run = await runInto('{ "talk": { "forbiddenCharacters": "." } }');
    expect(run).toMatchObject({ exitCode: 1, said: '', isMade: false });
    expect(run.faults).toContain('talk.forbiddenCharacters: ');
  });

  test('a stop that came while the file of rules was read ends it too', async () => {
    const run = await runInto('{}', AbortSignal.abort());
    expect(run).toMatchObject({ exitCode: 1, said: '', isMade: false });
    expect(run.faults).toContain('The import was stopped.');
  });
});
