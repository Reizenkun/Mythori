// Finds what is missing in the translations of the interface: the tests and the build both run it.
// yapyak's own check passes with a stale entry, with a text read at module scope, with a language
// that has no file and with a plural that lacks a form of its language.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseTemplate, type Template } from 'yapyak/template/internal';
import { z } from 'zod';

const SOURCE_LANGUAGE = 'en';

/** The languages of the interface, sorted. */
export const LANGUAGES: readonly string[] = [SOURCE_LANGUAGE, 'ko', 'ru', 'zh-Hans'];

const PACKAGE_FOLDER = new URL('../', import.meta.url);
const TOOL_LIMIT_MS = 120_000;
// The status holds a piece of the code around each text: Node's own limit of 1 MiB would end the
// run at about a thousand texts.
const TOOL_OUTPUT_BYTES = 64 * 1024 * 1024;
const DIAGNOSTIC_CODE = /YAP\d{4}/g;
const SHOWN_CHARACTERS = 300;

const STATUS = z.object({
  locales: z.array(z.string()),
  totalMessages: z.number(),
  messages: z.array(z.object({ source: z.string() })),
  missing: z.array(
    z.object({
      locale: z.string(),
      fileId: z.string(),
      source: z.string(),
      context: z.string().optional(),
    }),
  ),
});

type Status = z.infer<typeof STATUS>;

interface ToolRun {
  exitCode: number | null;
  /** The answer alone; output holds the error stream too. */
  answer: string;
  output: string;
  failure: string | null;
}

/** The plural forms a text lacks for its language. */
export function pluralFaults(language: string, text: string): string[] {
  return pluralFaultsIn(language, parseTemplate(text).template);
}

function pluralFaultsIn(language: string, template: Template): string[] {
  const faults: string[] = [];
  for (const node of template) {
    if (node.kind !== 'plural' && node.kind !== 'select') {
      continue;
    }
    if (node.kind === 'plural') {
      const rules = new Intl.PluralRules(language, { type: node.pluralKind });
      const lacking = rules
        .resolvedOptions()
        .pluralCategories.filter((category) => !Object.hasOwn(node.branches, category));
      if (lacking.length > 0) {
        const forms = lacking.join(', ');
        faults.push(`{${node.name}} lacks the ${node.pluralKind} forms ${forms} of ${language}`);
      }
    }
    for (const branch of Object.values(node.branches)) {
      faults.push(...pluralFaultsIn(language, branch));
    }
  }
  return faults;
}

/** The faults of one locale file: not JSON, or a translation that lacks plural forms. */
export function fileFaults(language: string, fileText: string): string[] {
  const file = `locales/${language}.json`;
  let content: unknown;
  try {
    content = JSON.parse(fileText);
  } catch (error) {
    return [`${file} is not JSON: ${messageOf(error)}`];
  }
  const faults: string[] = [];
  for (const [sourceFile, texts] of entriesOf(content)) {
    for (const [source, translation] of entriesOf(texts)) {
      const place = `${file}, ${sourceFile}, "${source}"`;
      faults.push(...translationFaultsAt(place, language, translation));
    }
  }
  return faults;
}

// A translation is a text, or one text for each context in which the source text is used.
function translationFaultsAt(place: string, language: string, translation: unknown): string[] {
  if (typeof translation === 'string') {
    return pluralFaults(language, translation).map((fault) => `${place}: ${fault}`);
  }
  return entriesOf(translation).flatMap(([context, text]) =>
    typeof text === 'string'
      ? pluralFaults(language, text).map((fault) => `${place}, "${context}": ${fault}`)
      : [],
  );
}

// A value of another shape gives nothing here: the tool reports the texts it holds no translation of.
function entriesOf(value: unknown): [string, unknown][] {
  return typeof value === 'object' && value !== null ? Object.entries(value) : [];
}

/** The faults in the tool's status answer: not the expected JSON, other languages than the four, no text found, a text without a translation. */
export function statusFaults(statusText: string): string[] {
  const status = statusOf(statusText);
  if (status === null) {
    return [`the tool's status cannot be read: ${statusText.slice(0, SHOWN_CHARACTERS)}`];
  }
  const faults: string[] = [];
  const languages = [...status.locales].sort().join(', ');
  const expected = LANGUAGES.join(', ');
  if (languages !== expected) {
    faults.push(`the languages are ${languages}, not ${expected}`);
  }
  if (status.totalMessages === 0) {
    faults.push('the tool found no text in the code');
  }
  for (const { locale, fileId, source, context } of status.missing) {
    const inContext = context === undefined ? '' : ` in the context "${context}"`;
    faults.push(`${locale} has no translation of "${source}"${inContext} (${fileId})`);
  }
  return faults;
}

function statusOf(statusText: string): Status | null {
  try {
    return STATUS.parse(JSON.parse(statusText));
  } catch {
    return null;
  }
}

/** The faults of the tool's check run: it did not start or end, a non-zero exit, any diagnostic code in its output. */
export function diagnosticFaults(run: {
  exitCode: number | null;
  output: string;
  failure: string | null;
}): string[] {
  if (run.failure !== null) {
    return [run.failure];
  }
  const codes = [...new Set(run.output.match(DIAGNOSTIC_CODE) ?? [])];
  if (run.exitCode === 0 && codes.length === 0) {
    return [];
  }
  const named = codes.length > 0 ? ` and ${codes.join(', ')}` : '';
  return [`the tool's check ended with code ${run.exitCode}${named}:\n${run.output.trim()}`];
}

/** Runs the tool on this package and gathers every fault. */
export function translationFaults(): { faults: string[]; texts: number } {
  const statusRun = runTool('status', '--json');
  const status = statusOf(statusRun.answer);
  const faults = statusRun.failure === null ? statusFaults(statusRun.answer) : [statusRun.failure];
  for (const { source } of status?.messages ?? []) {
    const lacking = pluralFaults(SOURCE_LANGUAGE, source);
    faults.push(...lacking.map((fault) => `the text "${source}": ${fault}`));
  }
  for (const language of LANGUAGES.filter((code) => code !== SOURCE_LANGUAGE)) {
    faults.push(...localeFileFaults(language));
  }
  faults.push(...diagnosticFaults(runTool('check')));
  return { faults, texts: status?.totalMessages ?? 0 };
}

function localeFileFaults(language: string): string[] {
  let fileText: string;
  try {
    fileText = readFileSync(new URL(`locales/${language}.json`, PACKAGE_FOLDER), 'utf8');
  } catch (error) {
    return [`locales/${language}.json cannot be read: ${messageOf(error)}`];
  }
  return fileFaults(language, fileText);
}

function runTool(...args: string[]): ToolRun {
  const command = `yapyak ${args.join(' ')}`;
  const run = spawnSync(process.execPath, [toolProgram(), ...args], {
    cwd: fileURLToPath(PACKAGE_FOLDER),
    encoding: 'utf8',
    timeout: TOOL_LIMIT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: TOOL_OUTPUT_BYTES,
    windowsHide: true,
  });
  const answer = run.stdout ?? '';
  const output = `${answer}${run.stderr ?? ''}`;
  return { exitCode: run.status, answer, output, failure: failureOf(command, run.error) };
}

function failureOf(command: string, error: NodeJS.ErrnoException | undefined): string | null {
  if (error === undefined) {
    return null;
  }
  return error.code === 'ETIMEDOUT'
    ? `${command} did not end within ${TOOL_LIMIT_MS / 1000} s`
    : `${command} did not run: ${error.message}`;
}

// yapyak exports no path to its program or its package.json: both are found from its entry file.
function toolProgram(): string {
  const manifest = new URL('../package.json', import.meta.resolve('yapyak'));
  const { bin } = JSON.parse(readFileSync(manifest, 'utf8'));
  return fileURLToPath(new URL(bin.yapyak, manifest));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (import.meta.main) {
  const { faults, texts } = translationFaults();
  for (const fault of faults) {
    console.error(fault);
  }
  if (faults.length === 0) {
    console.log(`${texts} texts in ${LANGUAGES.length} languages`);
  } else {
    process.exitCode = 1;
  }
}
