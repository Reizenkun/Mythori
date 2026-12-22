import { defineConfig } from 'vitest/config';

// The limit of a test or a hook that names none of its own. It is long on purpose: on a busy
// machine a start of a process, a call to the database or a read of the disk takes many times
// longer, and it outlasts the limit a database test names for a start or a stop of a server,
// so such a wait ends with its own reason. A test names a limit only where it must be longer
// still. Every package that runs vitest by itself holds this same file; a test in tools/lint
// keeps them equal. To find a hang quickly:
// npm test -w <package> -- --testTimeout 5000 --hookTimeout 10000 <path>
const DEFAULT_LIMIT_MS = 240_000;

export default defineConfig({
  test: { testTimeout: DEFAULT_LIMIT_MS, hookTimeout: DEFAULT_LIMIT_MS },
});
