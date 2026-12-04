import { readFile, writeFile } from 'node:fs/promises';
import {
  decryptServiceKey,
  encryptServiceKey,
  KeyUnreadableError,
  type MasterKey,
} from '@mythori/data/keys/index.ts';
import { readLaunchLine } from '../../src/tools/launch-line.ts';
import { portLine } from '../../src/tools/port-line.ts';
import { MADE_UP_SERVICE_KEY } from './run-service-key-program.ts';

// A backend in a process of its own that does with the master key what the real one will: it reads
// the key from the launch line, stores a service key encrypted with it in the file named by its
// first argument, and on a later start reads that service key back. It also says whether the key
// reached it by the environment or the command line. It prints neither key.

const STAND_IN_PORT = 49152;

async function serviceKeyState(masterKey: MasterKey, cipherPath: string): Promise<string> {
  let cipher: string;
  try {
    cipher = await readFile(cipherPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    const encrypted = encryptServiceKey(masterKey, MADE_UP_SERVICE_KEY);
    await writeFile(cipherPath, encrypted.cipher, { flag: 'wx' });
    return 'stored';
  }
  try {
    decryptServiceKey(masterKey, cipher);
    return 'read';
  } catch (error) {
    if (error instanceof KeyUnreadableError) {
      return `not read: ${error.reason}`;
    }
    throw error;
  }
}

function yesOrNo(isFound: boolean): string {
  return isFound ? 'yes' : 'no';
}

async function main(): Promise<void> {
  const cipherPath = process.argv[2];
  if (cipherPath === undefined) {
    throw new Error('no file for the service key was named');
  }
  const launch = await readLaunchLine(process.stdin);
  const keyText = launch.masterKey.export().toString('hex');
  const inEnvironment = Object.entries(process.env).some(
    ([name, value]) => name.includes(keyText) || (value ?? '').includes(keyText),
  );
  const inCommandLine = [...process.execArgv, ...process.argv].some((argument) =>
    argument.includes(keyText),
  );
  const serviceKey = await serviceKeyState(launch.masterKey, cipherPath);
  const lines = [
    `stand-in: service key ${serviceKey}`,
    `stand-in: master key in the environment: ${yesOrNo(inEnvironment)}`,
    `stand-in: master key in the command line: ${yesOrNo(inCommandLine)}`,
  ];
  // The port line comes after standard error has taken the three lines, so a shell that has read
  // the port finds them in its journal.
  process.stderr.write(`${lines.join('\n')}\n`, () => {
    process.stdout.write(portLine(STAND_IN_PORT));
  });
  // Stays up while its input is open: the shell holds it open, and a test's run closes it at once.
  process.stdin.resume();
}

try {
  await main();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  process.stderr.write(`stand-in: cannot start: ${reason}\n`, () => {
    process.exit(1);
  });
}
