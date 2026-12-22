import { join } from 'node:path';
import { reasonText, runProgram } from '@mythori/system/processes/index.ts';
import { newestCrtFolder } from '../tools/crt-folder.ts';
import type { CrtFolder } from '../types/stage.ts';

/** How long vswhere may take to look through the installed Visual Studios. */
export const VSWHERE_LIMIT_MS = 30_000;

const PROGRAM_FILES = 'ProgramFiles(x86)';
const VSWHERE = 'Microsoft Visual Studio\\Installer\\vswhere.exe';
// Each toolset names its library folder after itself, such as Microsoft.VC143.CRT.
const LIBRARY = 'VC\\Redist\\MSVC\\*\\x64\\Microsoft.VC*.CRT\\vcruntime140.dll';

function refusal(why: string, cause?: unknown): Error {
  return new Error(
    `the Visual C++ libraries come from a Visual Studio with the C++ tools, and ${why}`,
    { cause },
  );
}

/** The newest folder of Visual C++ libraries among the Visual Studios of this machine. */
export async function vcRuntimeFolder(): Promise<CrtFolder> {
  const programFiles = process.env[PROGRAM_FILES];
  if (programFiles === undefined) {
    throw refusal(`${LIBRARY} cannot be looked for: ${PROGRAM_FILES} is not set`);
  }
  // Every instance is asked, not the latest alone: the latest may have no C++ tools.
  const args = ['-utf8', '-products', '*', '-find', LIBRARY];
  let output: string;
  try {
    output = await runProgram(join(programFiles, VSWHERE), args, VSWHERE_LIMIT_MS);
  } catch (error) {
    throw refusal(`${LIBRARY} could not be looked for: ${reasonText(error)}`, error);
  }
  const newest = newestCrtFolder(output.split('\n'));
  if (newest === null) {
    throw refusal(`vswhere found no ${LIBRARY}`);
  }
  return newest;
}
