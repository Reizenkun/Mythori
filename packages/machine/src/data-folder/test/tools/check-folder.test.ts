import { mkdir, readdir, readFile, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, type TestContext, test } from 'vitest';
import { removeTemporaryFolders, temporaryFolder } from '../../../test-temporary-folder/index.ts';
import {
  checkDataFolder,
  DATA_SUBFOLDER,
  defaultDataFolder,
  MAX_DATA_FOLDER_LENGTH,
  RUNTIME_FOLDER,
} from '../../tools/check-folder.ts';
import type { FolderProblem, FolderVerdict, ProgramPlaces } from '../../types/data-folder.ts';
import {
  DENIED_CAUSE,
  IS_ROOT,
  ROOT_SKIP_NOTE,
  whileDenied,
  whileFilesDeniedBelow,
} from '../denied-folder.ts';
import { missingDriveRoot } from '../missing-drive.ts';

const IS_WINDOWS = process.platform === 'win32';

// The shell's service folder of an installed copy; a debug build's lies beside it.
const SERVICE_NAME = 'app.mythori.desktop';
const DEBUG_SERVICE_NAME = 'app.mythori.desktop.debug';

afterEach(removeTemporaryFolders);

interface Setup {
  root: string;
  places: ProgramPlaces;
}

// A temporary root that holds an installed program with its runtime, and the shell's service
// folder.
async function setUp(): Promise<Setup> {
  const root = await temporaryFolder();
  const programFolder = join(root, 'program');
  await mkdir(join(programFolder, RUNTIME_FOLDER), { recursive: true });
  const serviceFolder = join(root, 'local', SERVICE_NAME);
  await mkdir(serviceFolder, { recursive: true });
  return { root, places: { programFolder, serviceFolder } };
}

async function stands(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

function refused(problem: FolderProblem): FolderVerdict {
  return { ok: false, problem };
}

// A folder right in the root whose path has exactly this many characters.
function folderOfLength(root: string, length: number): string {
  const name = 'x'.repeat(length - root.length - sep.length);
  return join(root, name);
}

async function linkTo(target: string, link: string): Promise<string> {
  await symlink(target, link, 'junction');
  return link;
}

// The program's runtime folder taken away; the path it stood at is returned.
async function removeRuntime(places: ProgramPlaces): Promise<string> {
  const runtime = join(places.programFolder, RUNTIME_FOLDER);
  await rmdir(runtime);
  return runtime;
}

describe('checkDataFolder accepts', () => {
  test('the default data folder inside the program folder, and makes it', async () => {
    const { places } = await setUp();
    const folder = defaultDataFolder(places.programFolder);
    expect(folder).toBe(join(places.programFolder, DATA_SUBFOLDER));
    expect(await checkDataFolder(folder, places)).toEqual({ ok: true, folder });
    expect(await readdir(folder)).toEqual([]);
  });

  test('a standing folder with files, and leaves them as they were', async () => {
    const { root, places } = await setUp();
    const folder = join(root, 'kept');
    await mkdir(folder);
    await writeFile(join(folder, 'notes.txt'), 'kept');
    expect(await checkDataFolder(folder, places)).toEqual({ ok: true, folder });
    expect(await readdir(folder)).toEqual(['notes.txt']);
    expect(await readFile(join(folder, 'notes.txt'), 'utf8')).toBe('kept');
  });

  test('a folder above the program folder', async () => {
    const { root, places } = await setUp();
    expect(await checkDataFolder(root, places)).toEqual({ ok: true, folder: root });
  });

  test('a folder above the service folder', async () => {
    const { root, places } = await setUp();
    const folder = join(root, 'local');
    expect(await checkDataFolder(folder, places)).toEqual({ ok: true, folder });
  });

  test("a folder whose name begins with the service folder's name", async () => {
    const { root, places } = await setUp();
    const folder = join(root, 'local', DEBUG_SERVICE_NAME);
    expect(await checkDataFolder(folder, places)).toEqual({ ok: true, folder });
  });

  test(`a path of ${MAX_DATA_FOLDER_LENGTH} characters, and makes the folder`, async () => {
    const { root, places } = await setUp();
    const folder = folderOfLength(root, MAX_DATA_FOLDER_LENGTH);
    expect(await checkDataFolder(folder, places)).toEqual({ ok: true, folder });
    expect(await stands(folder)).toBe(true);
  });

  test('and names the folder as written and normalised, not by its real path', async () => {
    const { root, places } = await setUp();
    await mkdir(join(root, 'target'));
    const link = await linkTo(join(root, 'target'), join(root, 'link'));
    const folder = join(link, 'x');
    expect(await checkDataFolder(`${folder}${sep}`, places)).toEqual({ ok: true, folder });
    expect(await stands(join(root, 'target', 'x'))).toBe(true);
  });
});

describe('checkDataFolder refuses by the written path', () => {
  test('a path that is not a full one', async () => {
    const { places } = await setUp();
    const verdict = await checkDataFolder('data', places);
    expect(verdict).toEqual(refused({ code: 'not_absolute' }));
  });

  test('a name no folder can have', async () => {
    const { root, places } = await setUp();
    const verdict = await checkDataFolder(join(root, 'a\u0000b'), places);
    expect(verdict).toEqual(refused({ code: 'bad_name' }));
  });

  test(`a path over ${MAX_DATA_FOLDER_LENGTH} characters, with the limit, and makes nothing`, async () => {
    const { root, places } = await setUp();
    const folder = folderOfLength(root, MAX_DATA_FOLDER_LENGTH + 1);
    const verdict = await checkDataFolder(folder, places);
    expect(verdict).toEqual(refused({ code: 'too_long', limit: MAX_DATA_FOLDER_LENGTH }));
    expect(await stands(folder)).toBe(false);
  });
});

describe('checkDataFolder refuses the program folder', () => {
  const PROGRAM_FOLDER = refused({ code: 'program_folder' });

  test('itself', async () => {
    const { places } = await setUp();
    expect(await checkDataFolder(places.programFolder, places)).toEqual(PROGRAM_FOLDER);
  });

  test('its runtime folder', async () => {
    const { places } = await setUp();
    const folder = join(places.programFolder, RUNTIME_FOLDER);
    expect(await checkDataFolder(folder, places)).toEqual(PROGRAM_FOLDER);
  });

  test('a folder inside its runtime folder, and makes nothing', async () => {
    const { places } = await setUp();
    const folder = join(places.programFolder, RUNTIME_FOLDER, 'x');
    expect(await checkDataFolder(folder, places)).toEqual(PROGRAM_FOLDER);
    expect(await stands(folder)).toBe(false);
  });

  test.runIf(IS_WINDOWS)('its runtime folder written in another letter case', async () => {
    const { places } = await setUp();
    const folder = join(places.programFolder, RUNTIME_FOLDER.toUpperCase(), 'x');
    expect(await checkDataFolder(folder, places)).toEqual(PROGRAM_FOLDER);
  });

  test('a folder behind a link into its runtime folder', async () => {
    const { root, places } = await setUp();
    const runtime = join(places.programFolder, RUNTIME_FOLDER);
    const link = await linkTo(runtime, join(root, 'link'));
    expect(await checkDataFolder(join(link, 'x'), places)).toEqual(PROGRAM_FOLDER);
  });

  test('a folder where its runtime folder links to, and makes nothing there', async () => {
    const { root, places } = await setUp();
    const elsewhere = join(root, 'elsewhere');
    await mkdir(elsewhere);
    await linkTo(elsewhere, await removeRuntime(places));
    expect(await checkDataFolder(join(elsewhere, 'data'), places)).toEqual(PROGRAM_FOLDER);
    expect(await readdir(elsewhere)).toEqual([]);
    const folder = defaultDataFolder(places.programFolder);
    expect(await checkDataFolder(folder, places)).toEqual({ ok: true, folder });
  });

  test('a folder inside its runtime folder while that does not stand, and makes nothing', async () => {
    const { places } = await setUp();
    const runtime = await removeRuntime(places);
    expect(await checkDataFolder(join(runtime, 'x'), places)).toEqual(PROGRAM_FOLDER);
    expect(await stands(runtime)).toBe(false);
  });
});

describe('checkDataFolder refuses the service folder', () => {
  const SERVICE_FOLDER = refused({ code: 'service_folder' });

  test('itself', async () => {
    const { places } = await setUp();
    expect(await checkDataFolder(places.serviceFolder, places)).toEqual(SERVICE_FOLDER);
  });

  test('a folder inside it, and makes nothing', async () => {
    const { places } = await setUp();
    const folder = join(places.serviceFolder, 'data');
    expect(await checkDataFolder(folder, places)).toEqual(SERVICE_FOLDER);
    expect(await stands(folder)).toBe(false);
  });

  test.runIf(IS_WINDOWS)('it written in another letter case', async () => {
    const { places } = await setUp();
    const folder = join(places.serviceFolder.toUpperCase(), 'data');
    expect(await checkDataFolder(folder, places)).toEqual(SERVICE_FOLDER);
  });

  test('a folder behind a link into it', async () => {
    const { root, places } = await setUp();
    const link = await linkTo(places.serviceFolder, join(root, 'link'));
    expect(await checkDataFolder(join(link, 'data'), places)).toEqual(SERVICE_FOLDER);
  });

  test('a folder inside it while it does not stand yet', async () => {
    const { root, places } = await setUp();
    const serviceFolder = join(root, 'not-yet', SERVICE_NAME);
    const folder = join(serviceFolder, 'data');
    const verdict = await checkDataFolder(folder, { ...places, serviceFolder });
    expect(verdict).toEqual(SERVICE_FOLDER);
  });
});

describe('checkDataFolder refuses what is no folder', () => {
  const NOT_A_FOLDER = refused({ code: 'not_a_folder' });

  test('a file', async () => {
    const { root, places } = await setUp();
    const file = join(root, 'file.txt');
    await writeFile(file, 'x');
    expect(await checkDataFolder(file, places)).toEqual(NOT_A_FOLDER);
  });

  test('a path under a file', async () => {
    const { root, places } = await setUp();
    const file = join(root, 'file.txt');
    await writeFile(file, 'x');
    expect(await checkDataFolder(join(file, 'sub'), places)).toEqual(NOT_A_FOLDER);
  });
});

describe('checkDataFolder refuses a folder it cannot write in', () => {
  test('a standing folder where no file can be made, and leaves nothing in it', async (ctx) => {
    ctx.skip(IS_ROOT, ROOT_SKIP_NOTE);
    const { root, places } = await setUp();
    const folder = join(root, 'denied');
    await mkdir(folder);
    const verdict = await whileDenied(folder, () => checkDataFolder(folder, places));
    expect(verdict).toEqual(refused({ code: 'not_writable', cause: DENIED_CAUSE }));
    expect(await readdir(folder)).toEqual([]);
  });

  test('a new folder under a folder where nothing can be made, and makes nothing', async (ctx) => {
    ctx.skip(IS_ROOT, ROOT_SKIP_NOTE);
    const { root, places } = await setUp();
    const parent = join(root, 'denied');
    await mkdir(parent);
    const folder = join(parent, 'a', 'b');
    const verdict = await whileDenied(parent, () => checkDataFolder(folder, places));
    expect(verdict).toEqual(refused({ code: 'not_writable', cause: DENIED_CAUSE }));
    expect(await readdir(parent)).toEqual([]);
  });

  // Only Windows lets a folder's rule pass to the folders made below it, so that the folders
  // can be made and a file in them cannot.
  test.runIf(IS_WINDOWS)(
    'and removes the folders it made, keeping the one that stood',
    async () => {
      const { root, places } = await setUp();
      const parent = join(root, 'parent');
      await mkdir(parent);
      const folder = join(parent, 'a', 'b');
      const verdict = await whileFilesDeniedBelow(parent, () => checkDataFolder(folder, places));
      expect(verdict).toEqual(refused({ code: 'not_writable', cause: DENIED_CAUSE }));
      expect(await stands(parent)).toBe(true);
      expect(await readdir(parent)).toEqual([]);
    },
  );

  // Elsewhere every path has the root '/' above it, which always stands.
  test.runIf(IS_WINDOWS)('a folder on a drive that does not exist', async (ctx: TestContext) => {
    const { places } = await setUp();
    const drive = await missingDriveRoot();
    if (drive === null) {
      ctx.skip('every drive letter names a drive here');
    }
    const verdict = await checkDataFolder(join(drive, 'data'), places);
    expect(verdict).toEqual(refused({ code: 'not_writable', cause: 'ENOENT' }));
  });
});

describe('checkDataFolder tells what it could not check', () => {
  const LOOPED = refused({ code: 'not_checked', cause: 'ELOOP' });

  test('a folder behind a link that leads to itself', async () => {
    const { root, places } = await setUp();
    const loop = join(root, 'loop');
    await linkTo(loop, loop);
    expect(await checkDataFolder(join(loop, 'data'), places)).toEqual(LOOPED);
  });

  test('a program folder behind a link that leads to itself', async () => {
    const { root, places } = await setUp();
    const loop = join(root, 'loop');
    await linkTo(loop, loop);
    const programPlaces = { ...places, programFolder: join(loop, 'program') };
    expect(await checkDataFolder(join(root, 'data'), programPlaces)).toEqual(LOOPED);
    expect(await stands(join(root, 'data'))).toBe(false);
  });

  test('a runtime folder that is a link leading to itself, and makes nothing', async () => {
    const { root, places } = await setUp();
    const runtime = await removeRuntime(places);
    await linkTo(runtime, runtime);
    expect(await checkDataFolder(join(root, 'data'), places)).toEqual(LOOPED);
    expect(await stands(join(root, 'data'))).toBe(false);
  });

  test('a service folder behind a link that leads to itself', async () => {
    const { root, places } = await setUp();
    const loop = join(root, 'loop');
    await linkTo(loop, loop);
    const servicePlaces = { ...places, serviceFolder: join(loop, SERVICE_NAME) };
    expect(await checkDataFolder(join(root, 'data'), servicePlaces)).toEqual(LOOPED);
  });
});

describe('checkDataFolder reads the places as they were when it was called', () => {
  test('a program folder changed while the check runs', async () => {
    const { root, places } = await setUp();
    const folder = join(places.programFolder, RUNTIME_FOLDER, 'x');
    const checking = checkDataFolder(folder, places);
    places.programFolder = join(root, 'elsewhere');
    expect(await checking).toEqual(refused({ code: 'program_folder' }));
  });

  test('a service folder changed while the check runs', async () => {
    const { root, places } = await setUp();
    const folder = join(places.serviceFolder, 'data');
    const checking = checkDataFolder(folder, places);
    places.serviceFolder = join(root, 'elsewhere');
    expect(await checking).toEqual(refused({ code: 'service_folder' }));
  });
});
