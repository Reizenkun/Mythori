import { ensureUtf8Manifests } from '../system/utf8-manifests.ts';
import type { PostgresPrograms } from '../types/database.ts';

// Typed as string, not as its literal: on a system without the package, tsc would try to
// resolve a literal import and fail.
const WINDOWS_PROGRAMS_PACKAGE: string = '@embedded-postgres/windows-x64';

async function importWindowsPackage(): Promise<unknown> {
  try {
    return await import(WINDOWS_PROGRAMS_PACKAGE);
  } catch (error) {
    throw new Error(
      `the PostgreSQL programs for Windows are not installed: ${WINDOWS_PROGRAMS_PACKAGE}`,
      { cause: error },
    );
  }
}

function exportedPath(packageModule: unknown, name: string): string {
  const value = (packageModule as Record<string, unknown>)[name];
  const isPath = typeof value === 'string' && value !== '';
  if (!isPath) {
    throw new Error(`${WINDOWS_PROGRAMS_PACKAGE} gives no path for its export ${name}`);
  }
  return value;
}

/** The PostgreSQL programs: on Windows from the package, each with its UTF-8 manifest; elsewhere through PATH. */
export async function postgresPrograms(): Promise<PostgresPrograms> {
  if (process.platform !== 'win32') {
    return { initdb: 'initdb', postgres: 'postgres', pgCtl: 'pg_ctl' };
  }
  const packageModule = await importWindowsPackage();
  const programs: PostgresPrograms = {
    initdb: exportedPath(packageModule, 'initdb'),
    postgres: exportedPath(packageModule, 'postgres'),
    pgCtl: exportedPath(packageModule, 'pg_ctl'),
  };
  await ensureUtf8Manifests(programs);
  return programs;
}
