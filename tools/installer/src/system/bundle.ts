import { isBuiltin } from 'node:module';
import { type BuildOptions, type BuildResult, build, type Message, stop } from 'esbuild';

/** How long a bundle may take; it takes seconds. */
export const BUNDLE_LIMIT_MS = 120_000;

/**
 * Packages that a `require()` or an `import()` in the bundle names, that the staged program does
 * not hold and does well without.
 */
export const ABSENT_AT_RUN = [
  // pg loads it only when a caller asks for pg.native, and the program does not.
  'pg-native',
  // debug tries it inside a try and colours nothing without it.
  'supports-color',
] as const;

// A package of PostgreSQL's programs finds them beside its own file, so it is never bundled.
const POSTGRES_PACKAGES = '@embedded-postgres/';

// The code of CommonJS packages calls require(), which an ES module does not have.
const REQUIRE_BANNER =
  "import { createRequire as __stageCreateRequire } from 'node:module'; const require = __stageCreateRequire(import.meta.url);";

// Any account of the machine can make C:\node_modules, and for whatever the bundle does not find
// beside itself Node looks there, in NODE_PATH, in the home folder and beside its own folder. So
// what lies outside the bundle's folder is not loaded: it is answered as a package that is not
// there, with the code Node gives then, which the callers' own checks read. A lookup Node itself
// does not resolve passes through untouched.
const OUTSIDE_GUARD = String.raw`import { registerHooks as __stageRegisterHooks } from 'node:module';
const __stageHome = new URL('./', import.meta.url).href;
__stageRegisterHooks({
  resolve(specifier, context, nextResolve) {
    const found = nextResolve(specifier, context);
    if (found.url.startsWith('file:') && !found.url.startsWith(__stageHome)) {
      process.stderr.write('not loaded, it lies outside the program: ' + specifier + ' at ' + found.url + '\n');
      const refusal = new Error("Cannot find package '" + specifier + "': it lies outside the program, at " + found.url);
      refusal.code = context.conditions.includes('import') ? 'ERR_MODULE_NOT_FOUND' : 'MODULE_NOT_FOUND';
      throw refusal;
    }
    return found;
  },
});
`;

const OPTIONS = {
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // Elysia reads the text of its handlers, which shorter names would change.
  minify: false,
  external: [`${POSTGRES_PACKAGES}*`, 'pg-native'],
  banner: { js: `${REQUIRE_BANNER}\n${OUTSIDE_GUARD}` },
  // Read by the database's code: where the migrations lie, seen from the bundle.
  define: { MYTHORI_MIGRATIONS_PLACE: '"./migrations"' },
  metafile: true,
  // The warnings come with the result.
  logLevel: 'silent',
} as const satisfies BuildOptions;

type Bundle = BuildResult<{ write: false; metafile: true }>;

async function builtWithin(entry: string, workingFolder: string, limitMs: number): Promise<Bundle> {
  const building = build({ ...OPTIONS, entryPoints: [entry], absWorkingDir: workingFolder });
  const limit = Promise.withResolvers<null>();
  const timer = setTimeout(() => limit.resolve(null), limitMs);
  let result: Bundle | null;
  try {
    result = await Promise.race([building, limit.promise]);
  } finally {
    clearTimeout(timer);
  }
  if (result === null) {
    // It ends esbuild's process, and with it every other build of this program. Measured: the
    // promise of a build stopped so never settles, so nothing waits for `building` again.
    await stop();
    throw new Error(`the bundle of ${entry} did not end within ${limitMs} ms and was stopped`);
  }
  return result;
}

function warningText({ text, location }: Message): string {
  return location === null ? text : `${location.file}:${location.line}:${location.column}: ${text}`;
}

function isExpectedAtRun(name: string): boolean {
  const isKnownAbsent = ABSENT_AT_RUN.some((absent) => absent === name);
  return isBuiltin(name) || name.startsWith(POSTGRES_PACKAGES) || isKnownAbsent;
}

/**
 * The packages esbuild left for the run under a name written out in a `require()` or an `import()`,
 * and that the staged program does not hold. A lookup that is not in esbuild's list is not seen
 * here: a computed name, a `require` the code made for itself, `require.resolve`,
 * `import.meta.resolve`. Today's bundle has `bufferutil` and `utf-8-validate` (the WebSocket code of
 * crossws tries both and works without them) and `strtok3` (file-type imports it by a computed name
 * when asked to read a file by its path).
 */
function absentPackages({ metafile }: Bundle): string[] {
  const names = new Set<string>();
  for (const output of Object.values(metafile.outputs)) {
    for (const { path, external } of output.imports) {
      if (external && !isExpectedAtRun(path)) {
        names.add(path);
      }
    }
  }
  return [...names].sort();
}

const THREADS = ['node:worker_threads', 'worker_threads'];

/**
 * Why the bundle could load code past its guard, as far as esbuild's list shows: a package imported
 * by a statement, which runs before the guard, and Node's threads module under a name written out
 * in an import. Not seen here: the threads module reached another way (`process.getBuiltinModule`,
 * a `require` the code made for itself, an `import()` of a computed name), and a child process
 * that runs Node, such as `fork()`. A thread or a child that runs another file does not carry the
 * guard. Today's bundle starts no thread, and the only programs it starts are PostgreSQL's and
 * Windows' own: `taskkill`, PowerShell and `icacls`.
 */
function waysPastGuard({ metafile }: Bundle): string[] {
  const reasons = new Set<string>();
  for (const output of Object.values(metafile.outputs)) {
    for (const { path, external, kind } of output.imports) {
      if (external && kind === 'import-statement' && !isBuiltin(path)) {
        reasons.add(`it imports ${path} before its first line runs`);
      }
      if (THREADS.includes(path)) {
        reasons.add(
          'it imports node:worker_threads, and a thread it starts would not carry the guard',
        );
      }
    }
  }
  return [...reasons].sort();
}

/**
 * The program that begins at the entry file, as one file of JavaScript. Every package esbuild found
 * in its sources is inside the file, except PostgreSQL's and those of `ABSENT_AT_RUN`. A package
 * looked for in a way esbuild does not see is not inside: the comment on `absentPackages` names
 * those ways and today's packages. The names of its sources stand in it as seen from the working
 * folder.
 */
export async function bundleBackend(
  entry: string,
  workingFolder: string,
  limitMs: number = BUNDLE_LIMIT_MS,
): Promise<Uint8Array> {
  const bundle = await builtWithin(entry, workingFolder, limitMs);
  if (bundle.warnings.length > 0) {
    const warnings = bundle.warnings.map(warningText).join('\n');
    throw new Error(`the bundle of ${entry} came with warnings:\n${warnings}`);
  }
  // esbuild leaves a require() or an import() inside a try as it is when the package is not
  // there, and says nothing.
  const absent = absentPackages(bundle);
  if (absent.length > 0) {
    throw new Error(
      `the bundle would look for ${absent.join(', ')} when it runs, and the staged program does not hold them`,
    );
  }
  const reasons = waysPastGuard(bundle);
  if (reasons.length > 0) {
    throw new Error(`the bundle of ${entry} would get past its guard: ${reasons.join('; ')}`);
  }
  const [file, ...others] = bundle.outputFiles;
  if (file === undefined || others.length > 0) {
    throw new Error(
      `the bundle of ${entry} came as ${bundle.outputFiles.length} files in place of one`,
    );
  }
  return file.contents;
}
