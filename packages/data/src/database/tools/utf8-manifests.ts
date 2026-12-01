import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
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

const MANIFEST_ATTEMPTS = 10;
const MANIFEST_RETRY_MS = 25;

/** What one attempt ended with: the manifest found in place, or the error it met. */
type Attempt = { outcome: 'already-in-place' | 'in-place' } | { outcome: 'failed'; error: unknown };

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

async function attemptManifest(path: string): Promise<Attempt> {
  let current: string | null;
  try {
    current = await readManifest(path);
  } catch (error) {
    return { outcome: 'failed', error };
  }
  if (current === UTF8_MANIFEST_TEXT) {
    return { outcome: 'already-in-place' };
  }
  // Written aside and renamed, so a process starting the program never reads half a manifest;
  // each call has a draft of its own.
  const draftPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(draftPath, UTF8_MANIFEST_TEXT, 'utf8');
  try {
    await rename(draftPath, path);
  } catch (error) {
    // Windows refuses a rename onto a file another caller is replacing at that moment.
    // Measured: the other caller's text is in place 25 ms later, so the next attempt finds it.
    await rm(draftPath, { force: true });
    return { outcome: 'failed', error };
  }
  return { outcome: 'in-place' };
}

async function ensureUtf8Manifest(program: string): Promise<void> {
  const path = manifestPath(program);
  let lastError: unknown;
  for (let attempt = 1; attempt <= MANIFEST_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      await setTimeout(MANIFEST_RETRY_MS);
    }
    const result = await attemptManifest(path);
    const isUnchanged = attempt === 1 && result.outcome === 'already-in-place';
    if (isUnchanged) {
      return;
    }
    if (result.outcome !== 'failed') {
      // Measured on Windows: a program that once started without a manifest ignores one
      // added later, until the program's modification time changes. A caller that lost the
      // race sets it too, so every call returns with the time set after the manifest.
      const now = new Date();
      await utimes(program, now, now);
      return;
    }
    lastError = result.error;
  }
  throw lastError;
}

/** Puts the UTF-8 manifest beside each program, touching a program only when its manifest changed. */
export async function ensureUtf8Manifests(programs: PostgresPrograms): Promise<void> {
  for (const program of [programs.initdb, programs.postgres, programs.pgCtl]) {
    await ensureUtf8Manifest(program);
  }
}
