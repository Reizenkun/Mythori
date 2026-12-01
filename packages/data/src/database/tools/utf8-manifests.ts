import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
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

/**
 * What one attempt ended with: the manifest and the program's time both in place, the manifest
 * in place with the program's time still to set, or the error it met.
 */
type Attempt =
  | { outcome: 'already-in-place' }
  | { outcome: 'in-place' }
  | { outcome: 'failed'; error: unknown };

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

async function placedManifestAttempt(program: string, path: string): Promise<Attempt> {
  try {
    const programStats = await stat(program);
    const manifestStats = await stat(path);
    const isProgramOlder = programStats.mtimeMs < manifestStats.mtimeMs;
    return { outcome: isProgramOlder ? 'in-place' : 'already-in-place' };
  } catch (error) {
    return { outcome: 'failed', error };
  }
}

async function removeDraft(draftPath: string): Promise<void> {
  try {
    await rm(draftPath, { force: true });
  } catch {
    // The write's or the rename's own error is the one the caller reports.
  }
}

async function attemptManifest(program: string, path: string): Promise<Attempt> {
  let current: string | null;
  try {
    current = await readManifest(path);
  } catch (error) {
    return { outcome: 'failed', error };
  }
  if (current === UTF8_MANIFEST_TEXT) {
    return placedManifestAttempt(program, path);
  }
  // Written aside and renamed, so a process starting the program never reads half a manifest;
  // each call has a draft of its own.
  const draftPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(draftPath, UTF8_MANIFEST_TEXT, 'utf8');
    await rename(draftPath, path);
  } catch (error) {
    // Windows refuses a rename onto a file another caller is replacing at that moment.
    // Measured: the other caller's text is in place 25 ms later, so the next attempt finds it.
    // A write cut off on a full disk leaves its draft too, and each call names a new one.
    await removeDraft(draftPath);
    return { outcome: 'failed', error };
  }
  return { outcome: 'in-place' };
}

async function setTimeAfterManifest(program: string, path: string): Promise<void> {
  const manifestStats = await stat(path);
  // Not the current time: measured, Node's clock can be a millisecond behind the file
  // system's stamp on the manifest, and the next call would then write again.
  const afterManifest = new Date(Math.floor(manifestStats.mtimeMs) + 1);
  await utimes(program, afterManifest, afterManifest);
}

async function ensureUtf8Manifest(program: string): Promise<void> {
  const path = manifestPath(program);
  let lastError: unknown;
  let shouldWait = false;
  for (let attempt = 1; attempt <= MANIFEST_ATTEMPTS; attempt++) {
    if (shouldWait) {
      await setTimeout(MANIFEST_RETRY_MS);
    }
    const result = await attemptManifest(program, path);
    if (result.outcome === 'already-in-place') {
      return;
    }
    if (result.outcome === 'in-place') {
      // Measured on Windows: a program that once started without a manifest ignores one
      // added later, until the program's modification time changes. Another caller may
      // replace the manifest after its time was read here, so a call returns only from a
      // look that found the manifest in place and the program's time not older than it.
      await setTimeAfterManifest(program, path);
      lastError = new Error(
        `the modification time of ${program} could not be set after its manifest's`,
      );
      shouldWait = false;
      continue;
    }
    lastError = result.error;
    shouldWait = true;
  }
  throw lastError;
}

/** Puts the UTF-8 manifest beside each program, touching a program only when it is older than its manifest. */
export async function ensureUtf8Manifests(programs: PostgresPrograms): Promise<void> {
  for (const program of [programs.initdb, programs.postgres, programs.pgCtl]) {
    await ensureUtf8Manifest(program);
  }
}
