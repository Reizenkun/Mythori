/** The file by which a folder is known as this tool's own, and its text. */
export const STAGE_MARK = 'mythori-stage.txt';
export const STAGE_MARK_TEXT = 'A stage folder of the installer build. Each build empties it.\n';
/** Written last, so a stage that has it is whole. */
export const STAGE_REPORT = 'stage.json';
export const RUNTIME_FOLDER = 'runtime';
export const LICENCE_FOLDER = 'licenses';
/** All that a stage holds at its top. */
export const OWN_ENTRIES = [STAGE_MARK, STAGE_REPORT, RUNTIME_FOLDER, LICENCE_FOLDER] as const;

// The places in the stage, with forward slashes. The shell starts the backend by the first two,
// named in its src/tools/program.rs, and the check of a data folder in packages/machine names the
// runtime folder too: they change together.
export const NODE_PROGRAM = 'runtime/node.exe';
export const BACKEND_BUNDLE = 'runtime/backend/backend.mjs';
/** Beside the bundle, where the bundle looks for them. */
export const STAGED_MIGRATIONS = 'runtime/backend/migrations';
/** Where Node looks for the package when the bundle imports it. */
export const STAGED_PACKAGE = 'runtime/backend/node_modules/@embedded-postgres/windows-x64';

/** What the stage takes of the PostgreSQL package. */
export const PACKAGE_ENTRIES = ['package.json', 'LICENSE.md', 'dist', 'native'] as const;

/**
 * The PostgreSQL programs below their package's folder, as the package's own dist/index.js names
 * them: when the two part, the test of the staged backend fails.
 */
export const PACKAGE_PROGRAMS = {
  initdb: 'native/bin/initdb.exe',
  postgres: 'native/bin/postgres.exe',
  pgCtl: 'native/bin/pg_ctl.exe',
} as const;

export const LICENCE_TEXTS = ['node.txt', 'postgresql.txt'] as const;
