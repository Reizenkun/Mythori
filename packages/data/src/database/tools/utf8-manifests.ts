import { readFile, rename, utimes, writeFile } from 'node:fs/promises';
import type { PostgresPrograms } from '../types/database.ts';

/**
 * A manifest that switches a Windows program to the UTF-8 code page. Without it PostgreSQL
 * cannot create a database under a path with non-Latin letters.
 */
export const UTF8_MANIFEST_TEXT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1">
  <assemblyIdentity type="win32" name="mythori.postgres" version="1.0.0.0"/>
  <application>
    <windowsSettings>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </windowsSettings>
  </application>
</assembly>
`;

export function manifestPath(programPath: string): string {
  return `${programPath}.manifest`;
}

async function readManifest(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return null;
    }
    throw error;
  }
}

async function ensureUtf8Manifest(program: string): Promise<void> {
  const path = manifestPath(program);
  const current = await readManifest(path);
  if (current === UTF8_MANIFEST_TEXT) {
    return;
  }
  // Written aside and renamed, so a process starting the program never reads half a manifest.
  const draftPath = `${path}.${process.pid}.tmp`;
  await writeFile(draftPath, UTF8_MANIFEST_TEXT, 'utf8');
  await rename(draftPath, path);
  // Measured on Windows: a program that once started without a manifest ignores one added
  // later, until the program's modification time changes.
  const now = new Date();
  await utimes(program, now, now);
}

/** Puts the UTF-8 manifest beside each program, touching a program only when its manifest changed. */
export async function ensureUtf8Manifests(programs: PostgresPrograms): Promise<void> {
  for (const program of [programs.initdb, programs.postgres, programs.pgCtl]) {
    await ensureUtf8Manifest(program);
  }
}
