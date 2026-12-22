import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { LOCATION_PATH, locationAnswer } from '@mythori/shared/contract/location.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import {
  KILL_DEADLINE_MS,
  killTree,
  reasonText,
  runProgram,
  windowsSystemProgram,
} from '@mythori/system/processes/index.ts';
import { afterEach, describe, expect, test } from 'vitest';
import { ABSENT_AT_RUN } from '../../src/system/bundle.ts';
import { stageSources } from '../../src/system/sources.ts';
import { buildStage } from '../../src/system/stage.ts';
import { listTree, REMOVAL_WINDOW_MS, removeTree } from '../../src/system/stage-folder.ts';
import {
  BACKEND_BUNDLE,
  NODE_PROGRAM,
  PACKAGE_PROGRAMS,
  STAGED_PACKAGE,
} from '../../src/tools/layout.ts';
import { writeFiles } from '../fake-sources.ts';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

const CODE_PAGE_LIMIT_MS = 60_000;
// The real files, about two hundred megabytes, read, copied and listed.
const STAGE_ALLOWANCE_MS = 300_000;
const START_LIMIT_MS = 180_000;
const ANSWER_LIMIT_MS = 30_000;
const READY_LIMIT_MS = 300_000;
const PG_CTL_LIMIT_MS = 60_000;
const GUARD_LINE_LIMIT_MS = 30_000;
const TEST_LIMIT_MS =
  CODE_PAGE_LIMIT_MS +
  STAGE_ALLOWANCE_MS +
  START_LIMIT_MS +
  3 * ANSWER_LIMIT_MS +
  READY_LIMIT_MS +
  PG_CTL_LIMIT_MS +
  GUARD_LINE_LIMIT_MS +
  30_000;
const CLEANUP_LIMIT_MS = KILL_DEADLINE_MS + 60_000;
const FOLDER_WINDOW_MS = 30_000;
const POLL_MS = 250;

// Cyrillic, Hangul and Thai: no single Windows code page but UTF-8 holds the last two together,
// so a program that reads its paths in one of them cannot work here.
const NON_LATIN = 'жзи 가나다 กขค';
const UTF8_CODE_PAGE = 65_001;

const TOKEN = 'a'.repeat(64);
const MASTER_KEY = '3'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
// As apps/backend/src/tools/port-line.ts prints it.
const PORT_LINE_PREFIX = 'MYTHORI_PORT=';
// The cluster's folder in the data folder, as databasePlaces names it in
// packages/data/src/database/system/data-folder.ts.
const CLUSTER_FOLDER = 'pg';
const TOLD_CHARACTERS = 4000;
// What would lead the staged Node to code outside the stage, or to run it otherwise than at a user's.
const NODE_VARIABLES = ['NODE_OPTIONS', 'NODE_PATH', 'NODE_ENV'];

// How the bundle's guard begins the line on a file it did not load.
const GUARD_LINE = 'not loaded, it lies outside the program: ';
// The packages the program looks for and does well without. A developer's home folder lies above
// the test's folder and may hold one of them: the guard then refuses it and says so, as it should.
const DONE_WITHOUT: readonly string[] = ['bufferutil', 'utf-8-validate', ...ABSENT_AT_RUN];
const PLANTED_CODE =
  "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'ran.txt'), '');\n";

interface Backend {
  child: ChildProcessWithoutNullStreams;
  /** Date.now() just before the process was spawned. */
  spawnedAtMs: number;
  /** Null while the process runs. */
  exitSeenAtMs: number | null;
  stdout: string;
  stderr: string;
}

let root: string | null = null;
let backend: Backend | null = null;

afterEach(async () => {
  const started = backend;
  const folder = root;
  backend = null;
  root = null;
  const errors: unknown[] = [];
  if (started?.child.pid !== undefined) {
    try {
      await killTree({
        processId: started.child.pid,
        spawnedAtMs: started.spawnedAtMs,
        isRunning: () => started.exitSeenAtMs === null,
        exitSeenAtMs: () => started.exitSeenAtMs,
      });
    } catch (error) {
      errors.push(error);
    }
  }
  if (folder !== null) {
    // After a stop that failed the processes are still there, and a longer wait frees nothing.
    const windowMs = errors.length === 0 ? FOLDER_WINDOW_MS : REMOVAL_WINDOW_MS;
    try {
      await removeTree(folder, windowMs);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, errors.map(reasonText).join('; '));
  }
  if (errors.length === 1) {
    throw errors[0];
  }
}, CLEANUP_LIMIT_MS);

/** On a system that reads every path as UTF-8 the programs would work without their manifests. */
async function requireOtherCodePage(): Promise<void> {
  const powershell = windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe');
  const command = '[Text.Encoding]::Default.CodePage';
  const args = ['-NoProfile', '-NonInteractive', '-Command', command];
  const output = (await runProgram(powershell, args, CODE_PAGE_LIMIT_MS)).trim();
  if (!/^\d+$/.test(output)) {
    throw new Error(`the system's code page could not be read: ${output}`);
  }
  if (Number(output) === UTF8_CODE_PAGE) {
    throw new Error(
      "this system's code page is UTF-8, so the run cannot show that the manifests are in effect",
    );
  }
}

function plainEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) {
    // Windows takes a variable's name in any case of letters.
    if (NODE_VARIABLES.includes(name.toUpperCase())) {
      delete environment[name];
    }
  }
  return environment;
}

/** Starts the staged backend as the shell does, and leaves its standard input open. */
function startBackend(stageFolder: string, workingFolder: string, launch: object): Backend {
  const spawnedAtMs = Date.now();
  const child = spawn(join(stageFolder, NODE_PROGRAM), [join(stageFolder, BACKEND_BUNDLE)], {
    cwd: workingFolder,
    stdio: 'pipe',
    windowsHide: true,
    env: plainEnvironment(),
  });
  const started: Backend = { child, spawnedAtMs, exitSeenAtMs: null, stdout: '', stderr: '' };
  // Noted at once, so the cleanup ends it whatever fails from here on.
  backend = started;
  child.once('exit', () => {
    started.exitSeenAtMs = Date.now();
  });
  child.once('error', (error) => {
    started.exitSeenAtMs = Date.now();
    started.stderr += error.message;
  });
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    started.stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    started.stderr += chunk;
  });
  // A backend that ended cannot take its line; the wait for its port tells why it ended.
  child.stdin.on('error', () => {});
  child.stdin.write(`${JSON.stringify(launch)}\n`);
  return started;
}

function lastWords(started: Backend): string {
  return `the backend said:\n${started.stderr.slice(-TOLD_CHARACTERS)}`;
}

/** Looks until there is an answer; the backend's end or the limit ends the wait with its reason. */
async function until<Answer>(
  started: Backend,
  what: string,
  limitMs: number,
  look: () => Promise<Answer | null>,
): Promise<Answer> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    // Read before the look, so there is one more look after the end: its last output comes later.
    const hasEnded = started.exitSeenAtMs !== null;
    const answer = await look();
    if (answer !== null) {
      return answer;
    }
    if (hasEnded) {
      throw new Error(`the backend ended before ${what}; ${lastWords(started)}`);
    }
    if (performance.now() > deadline) {
      throw new Error(`${what} did not come within ${limitMs} ms; ${lastWords(started)}`);
    }
    await delay(POLL_MS);
  }
}

/** The answer to a request with status 200; an error with what the backend said to any other end. */
async function ask(started: Backend, url: string, choice?: { folder: string }): Promise<unknown> {
  let status: number;
  let text: string;
  try {
    const response = await fetch(url, {
      method: choice === undefined ? 'GET' : 'POST',
      headers: { [LAUNCH_TOKEN_HEADER]: TOKEN, 'content-type': 'application/json' },
      body: choice === undefined ? undefined : JSON.stringify(choice),
      redirect: 'error',
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    // A backend that is ending refuses the request before its last output has come.
    await delay(POLL_MS);
    throw new Error(`${url} gave no answer: ${reasonText(error)}; ${lastWords(started)}`, {
      cause: error,
    });
  }
  if (status !== 200) {
    throw new Error(`${url} answered ${status}: ${text}; ${lastWords(started)}`);
  }
  return JSON.parse(text);
}

/** The whole lines the bundle's guard has written so far. */
function guardLines(started: Backend): string[] {
  return started.stderr
    .split('\n')
    .slice(0, -1)
    .filter((line) => line.startsWith(GUARD_LINE));
}

/** Waits for the guard to say that it did not load the package planted above the stage. */
async function plantedRefusal(started: Backend): Promise<void> {
  await until(started, 'its look for bufferutil', GUARD_LINE_LIMIT_MS, async () => {
    const refused = guardLines(started).find(
      (line) =>
        line.startsWith(`${GUARD_LINE}bufferutil at `) &&
        line.endsWith('/node_modules/bufferutil/index.js'),
    );
    return refused ?? null;
  });
}

function isDoneWithout(guardLine: string): boolean {
  const [name = ''] = guardLine.slice(GUARD_LINE.length).split(' at ');
  return DONE_WITHOUT.includes(name);
}

async function portOf(started: Backend): Promise<number> {
  const line = await until(started, 'its port', START_LIMIT_MS, async () => {
    const end = started.stdout.indexOf('\n');
    return end === -1 ? null : started.stdout.slice(0, end);
  });
  expect(line).toMatch(new RegExp(`^${PORT_LINE_PREFIX}\\d+$`));
  return Number(line.slice(PORT_LINE_PREFIX.length));
}

/** The data folder, once its database is open. */
async function readyFolder(started: Backend, base: string): Promise<string> {
  return until(started, 'the open database', READY_LIMIT_MS, async () => {
    const answer = locationAnswer.parse(await ask(started, `${base}${LOCATION_PATH}`));
    if (answer.state === 'ready') {
      return answer.folder;
    }
    if (answer.state !== 'opening') {
      throw new Error(`the database did not open: ${JSON.stringify(answer)}`);
    }
    return null;
  });
}

describe.skipIf(process.platform !== 'win32')('the staged program', () => {
  // This is the one start of the real backend's bundle with its guard.
  // The run does not show which copy of the Visual C++ libraries PostgreSQL loaded: a developer's
  // Windows has them in System32 too. The build checks that the staged copies are there by name
  // and are not older than PostgreSQL's programs.
  test(
    'opens its database from the stage, loads nothing from outside it, and leaves the stage as it was',
    async () => {
      await requireOtherCodePage();
      root = await mkdtemp(join(tmpdir(), 'mythori-stage-'));
      const place = root;
      const stageFolder = join(place, `${NON_LATIN} stage`);
      const serviceFolder = join(place, `${NON_LATIN} service`);
      const dataFolder = join(place, `${NON_LATIN} data`);
      await mkdir(serviceFolder);
      await mkdir(dataFolder);
      const planted = join(place, 'node_modules', 'bufferutil');
      await writeFiles(planted, {
        'package.json': '{"name":"bufferutil","version":"0.0.0","main":"index.js"}',
        'index.js': PLANTED_CODE,
      });

      const report = await buildStage(await stageSources(REPOSITORY_ROOT), stageFolder);
      const bundle = report.files.find(({ path }) => path === BACKEND_BUNDLE);
      console.log(
        `the stage holds ${report.totalBytes} bytes in ${report.files.length} files, ${bundle?.bytes} of them the backend`,
      );
      // Where the path the backend's sources use would lead from the bundle: the migrations can
      // come only from the stage.
      expect(existsSync(join(place, 'migrations'))).toBe(false);
      const before = await listTree(stageFolder);

      const started = startBackend(stageFolder, place, {
        token: TOKEN,
        windowOrigin: WINDOW_ORIGIN,
        masterKey: MASTER_KEY,
        serviceFolder,
        programFolder: stageFolder,
      });
      const base = `http://127.0.0.1:${await portOf(started)}`;
      await ask(started, `${base}/api/health`);
      await plantedRefusal(started);
      const answer = await ask(started, `${base}${LOCATION_PATH}`, { folder: dataFolder });
      const chosen = locationAnswer.parse(answer);
      expect(chosen.state).toBe('opening');
      const opened = await readyFolder(started, base);

      // The backend starts postgres.exe itself, so its run says nothing of pg_ctl's manifest.
      const pgCtl = join(stageFolder, STAGED_PACKAGE, PACKAGE_PROGRAMS.pgCtl);
      await runProgram(pgCtl, ['status', '-D', join(opened, CLUSTER_FOLDER)], PG_CTL_LIMIT_MS);

      expect(guardLines(started).filter((line) => !isDoneWithout(line))).toEqual([]);
      expect(await readdir(planted)).not.toContain('ran.txt');

      expect(await listTree(stageFolder)).toEqual(before);
    },
    TEST_LIMIT_MS,
  );
});
