import { randomBytes } from 'node:crypto';
import { type FileHandle, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { causeOf } from '../tools/cause.ts';
import { folderForm, SYSTEM_FLAVOR } from '../tools/folder-form.ts';
import type { FormProblem, RecordRead } from '../types/data-folder.ts';

/**
 * The record of the chosen data folder, in the shell's service folder and so outside the data
 * folder it names: one line of JSON, {"dataFolder":"<path>"}, in UTF-8.
 */
export const CHOICE_FILE = 'data-folder.json';

const DRAFT_RANDOM_BYTES = 8;
const DRAFT_SUFFIX = '.draft';
const NO_FILE = 'ENOENT';

const NOT_JSON = `${CHOICE_FILE} is not JSON`;
const NOT_AN_OBJECT = `${CHOICE_FILE} holds no JSON object`;
const NO_FOLDER_TEXT = `${CHOICE_FILE} names no data folder as text`;
const FORM_REASONS: Record<FormProblem, string> = {
  not_absolute: `${CHOICE_FILE} names a data folder that is not a full path`,
  bad_name: `${CHOICE_FILE} names a data folder with a name no folder can have`,
};
const DRAFT = `the draft of ${CHOICE_FILE}`;

/** The data folder the record names; whether a folder stands there is not looked at. */
export function readRecord(serviceFolder: string): Promise<RecordRead> {
  return readRecordFile(path.join(serviceFolder, CHOICE_FILE));
}

// The one reader of a record, for the record itself and for a draft of it.
async function readRecordFile(file: string): Promise<RecordRead> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const cause = causeOf(error);
    if (cause === NO_FILE) {
      return { kind: 'none' };
    }
    return { kind: 'unreadable', reason: cause };
  }
  return folderOfRecord(text);
}

// The record names its folder as the check accepted it: a full path, read by this system's rules.
function folderOfRecord(text: string): RecordRead {
  const value = parseJson(text);
  if (value === undefined) {
    return { kind: 'unreadable', reason: NOT_JSON };
  }
  if (!isJsonObject(value)) {
    return { kind: 'unreadable', reason: NOT_AN_OBJECT };
  }
  const dataFolder = value.dataFolder;
  if (typeof dataFolder !== 'string') {
    return { kind: 'unreadable', reason: NO_FOLDER_TEXT };
  }
  const form = folderForm(dataFolder, SYSTEM_FLAVOR);
  if (!form.ok) {
    return { kind: 'unreadable', reason: FORM_REASONS[form.problem] };
  }
  return { kind: 'named', folder: dataFolder };
}

// JSON has no undefined, so it marks text that does not parse.
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Records the chosen folder in place of an earlier choice. The record is written whole beside it
 * and read back with the record's own reader; only then is it moved over the earlier one, so a
 * reader finds the old record or the new one, never a part. The move is the last step: when the
 * call rejects, the earlier record stands as it was.
 */
export async function recordChoice(serviceFolder: string, folder: string): Promise<void> {
  await mkdir(serviceFolder, { recursive: true });
  const record = path.join(serviceFolder, CHOICE_FILE);
  const draft = `${record}.${randomBytes(DRAFT_RANDOM_BYTES).toString('hex')}${DRAFT_SUFFIX}`;
  // Set before the write: a draft this call made goes, also when the write, the reading back or
  // the move fails. Only this call's own draft goes: 'wx' refuses a file that stood.
  let isDraftLeft = false;
  try {
    const handle = await open(draft, 'wx');
    isDraftLeft = true;
    await writeAndClose(handle, `${JSON.stringify({ dataFolder: folder })}\n`);
    const readBack = await readRecordFile(draft);
    const problem = readBackProblem(readBack, folder);
    if (problem !== null) {
      throw new Error(problem);
    }
    await rename(draft, record);
    isDraftLeft = false;
  } finally {
    if (isDraftLeft) {
      await removeDraft(draft);
    }
  }
}

function readBackProblem(read: RecordRead, folder: string): string | null {
  if (read.kind === 'unreadable') {
    return `${DRAFT} does not read back: ${read.reason}`;
  }
  if (read.kind === 'none') {
    return `${DRAFT} is gone before it was read back`;
  }
  if (read.folder !== folder) {
    return `${DRAFT} reads back as another folder`;
  }
  return null;
}

async function writeAndClose(handle: FileHandle, text: string): Promise<void> {
  try {
    await handle.writeFile(text, 'utf8');
    // On the disk before the move: a power cut after it must not leave an empty record in place
    // of the old one.
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function removeDraft(draft: string): Promise<void> {
  try {
    await rm(draft, { force: true });
  } catch {
    // The write's, the reading's or the move's own error is the one the caller gets.
  }
}
