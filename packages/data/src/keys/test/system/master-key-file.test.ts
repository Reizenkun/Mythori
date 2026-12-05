import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, describe, expect, test } from 'vitest';
import { readMasterKeyFile } from '../../system/master-key-file.ts';

const KEY_HEX = '5be0c93a174f6d28e1b7a04c9f3d58e2a6c10b7f493e8d25c0a71f6b3e9d4c82';
const KEY_BYTES = Buffer.from(KEY_HEX, 'hex');
const KEY_FILE_NAME = 'master-key';
// Windows keeps no such mode: there a file reads 666, or 444 when it is read-only.
const HAS_FILE_MODES = process.platform !== 'win32';
const SHARED_PERMISSION_BITS = 0o077;
const OWNER_ONLY_MODE = 0o600;
const READABLE_BY_ALL_MODE = 0o644;
// An open that waits for the pipe's writer fails the test at this limit instead of hanging the run.
const PIPE_REFUSAL_LIMIT_MS = 2000;

const KEY_TEXTS: ReadonlyArray<readonly [string, string]> = [
  ['a newline', `${KEY_HEX}\n`],
  ['no line end', KEY_HEX],
  ['a carriage return and a newline', `${KEY_HEX}\r\n`],
];

const WRONG_CONTENTS: ReadonlyArray<readonly [string, string]> = [
  ['62 characters', KEY_HEX.slice(0, 62)],
  ['the base64 of the key', KEY_BYTES.toString('base64')],
];

const SHARED_MODES: ReadonlyArray<readonly [string, number]> = [
  ['0644', 0o644],
  ['0640', 0o640],
  ['0604', 0o604],
  ['0660', 0o660],
];

const OWNER_ONLY_MODES: ReadonlyArray<readonly [string, number]> = [
  ['0600', 0o600],
  ['0400', 0o400],
];

const folders: string[] = [];

afterEach(async () => {
  const made = folders.splice(0);
  for (const folder of made) {
    await rm(folder, { recursive: true, force: true });
  }
});

async function newFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mythori-keys-'));
  folders.push(folder);
  return folder;
}

async function keyFileWith(content: string): Promise<string> {
  const path = join(await newFolder(), KEY_FILE_NAME);
  await writeFile(path, content, { encoding: 'utf8', mode: OWNER_ONLY_MODE });
  return path;
}

async function refusalOf(path: string): Promise<Error> {
  try {
    await readMasterKeyFile(path);
  } catch (error) {
    return error as Error;
  }
  throw new Error(`the file was taken for a master key: ${path}`);
}

describe('readMasterKeyFile', () => {
  test.each(KEY_TEXTS)('reads the key from a file with the key and %s', async (_name, content) => {
    const path = await keyFileWith(content);
    expect((await readMasterKeyFile(path)).export()).toEqual(KEY_BYTES);
  });

  test('refuses a missing file, naming its path, with the cause the system gave', async () => {
    const path = join(await newFolder(), KEY_FILE_NAME);
    const error = await refusalOf(path);
    expect(error.message).toContain(path);
    expect(error.cause).toMatchObject({ code: 'ENOENT' });
  });

  test('refuses a folder at the path, naming the path', async () => {
    const path = join(await newFolder(), KEY_FILE_NAME);
    await mkdir(path);
    const error = await refusalOf(path);
    expect(error.message).toContain('not a regular file');
    expect(error.message).toContain(path);
  });

  test.each(WRONG_CONTENTS)(
    'refuses a file holding %s, naming its path and not its content',
    async (_name, content) => {
      const path = await keyFileWith(content);
      const error = await refusalOf(path);
      expect(error.message).toContain(path);
      expect(inspect(error)).not.toContain(content);
    },
  );

  test('refuses an empty file, naming its path', async () => {
    const path = await keyFileWith('');
    expect((await refusalOf(path)).message).toContain(path);
  });

  test.runIf(HAS_FILE_MODES).each(SHARED_MODES)(
    'refuses a file of mode %s that others may reach, with the mode in the message',
    async (octal, mode) => {
      const path = await keyFileWith(`${KEY_HEX}\n`);
      await chmod(path, mode);
      const error = await refusalOf(path);
      expect(error.message).toContain(`mode ${octal}`);
      expect(error.message).toContain(path);
    },
  );

  test.runIf(HAS_FILE_MODES).each(OWNER_ONLY_MODES)(
    'reads a file of mode %s that only its owner may reach',
    async (_octal, mode) => {
      const path = await keyFileWith(`${KEY_HEX}\n`);
      await chmod(path, mode);
      expect((await readMasterKeyFile(path)).export()).toEqual(KEY_BYTES);
    },
  );

  test.runIf(HAS_FILE_MODES)(
    'refuses a named pipe at the path at once, naming the path',
    async () => {
      const path = join(await newFolder(), KEY_FILE_NAME);
      execFileSync('mkfifo', [path]);
      const error = await refusalOf(path);
      expect(error.message).toContain('not a regular file');
      expect(error.message).toContain(path);
    },
    PIPE_REFUSAL_LIMIT_MS,
  );

  test.runIf(!HAS_FILE_MODES)('on Windows reads the file whatever mode it shows', async () => {
    const path = await keyFileWith(`${KEY_HEX}\n`);
    await chmod(path, READABLE_BY_ALL_MODE);
    const { mode } = await stat(path);
    expect(mode & SHARED_PERMISSION_BITS).not.toBe(0);
    expect((await readMasterKeyFile(path)).export()).toEqual(KEY_BYTES);
  });
});
