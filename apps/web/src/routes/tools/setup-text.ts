import { t } from 'yapyak';
import { apiFailureText, refusalText } from '../../lib/tools/failure-text/index.ts';
import type { ApiFailure, Refusal } from '../../lib/types/api.ts';
import type { SetupNote, SetupTrouble } from '../types/setup.ts';

// The refusals that name a cause: the system's own word for why, as EPERM.
const CODES_WITH_CAUSE = ['location.not_writable', 'location.not_checked', 'location.not_recorded'];

/** Why the folder is asked for again. */
export function noteText(note: SetupNote): string {
  switch (note.kind) {
    case 'earlier_missing':
      return t('The folder chosen earlier was not found');
    case 'earlier_unreadable':
      return t('The earlier choice could not be read');
    case 'open_failed':
      return t('The data in this folder did not open');
    case 'refused':
      return folderRefusalText(note.refusal) ?? refusalText(note.refusal);
    case 'not_taken':
      return t('This folder was not checked, try again');
    case 'failure':
      return apiFailureText(note.failure) ?? t('Mythori could not check this folder');
    default:
      return note satisfies never;
  }
}

/** What the note holds beside its text, as it came; null when there is nothing more to say. */
export function noteDetail(note: SetupNote): string | null {
  switch (note.kind) {
    case 'earlier_missing':
      return said(note.folder);
    case 'earlier_unreadable':
    case 'open_failed':
      return said(note.reason);
    case 'refused':
      return refusalDetail(note.refusal);
    case 'not_taken':
      return null;
    case 'failure':
      return failureDetail(note.failure);
    default:
      return note satisfies never;
  }
}

/** Why the program does not know where the data folder stands. */
export function troubleText(trouble: SetupTrouble): string {
  if (trouble.kind === 'refused') {
    return refusalText(trouble.refusal);
  }
  return apiFailureText(trouble.failure) ?? t('The data folder could not be checked');
}

/** What the trouble holds beside its text, as it came; null when there is nothing more to say. */
export function troubleDetail(trouble: SetupTrouble): string | null {
  if (trouble.kind === 'refused') {
    return said(trouble.refusal.code);
  }
  return failureDetail(trouble.failure);
}

function failureDetail(failure: ApiFailure): string | null {
  if (failure.kind === 'no_backend') {
    return said(failure.failure.detail);
  }
  if (failure.kind === 'unreadable') {
    return String(failure.httpStatus);
  }
  return null;
}

// A detail that holds no words would stand on the screen as a heading with nothing under it.
function said(text: string): string | null {
  return text.trim() === '' ? null : text;
}

// The text of a refusal that is about the folder; null for any other code.
function folderRefusalText(refusal: Refusal): string | null {
  switch (refusal.code) {
    case 'location.not_absolute':
      return t('Enter the full path, starting with the drive');
    case 'location.bad_name':
      return t('The path holds a name Windows does not allow');
    case 'location.too_long':
      return tooLongText(refusal.details.limit);
    case 'location.program_folder':
      return t('Mythori keeps its own files here, choose another folder');
    case 'location.service_folder':
      return t('Choose a folder outside the program settings');
    case 'location.not_a_folder':
      return t('Part of this path is a file, not a folder');
    case 'location.not_writable':
      return t('Mythori cannot write to this folder');
    case 'location.not_checked':
      return t('Mythori could not check this folder');
    case 'location.not_recorded':
      return t('Mythori could not save the choice');
    default:
      return null;
  }
}

function tooLongText(limit: unknown): string {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return t('The path is too long');
  }
  return t('The path is longer than {limit, plural, one {# character} other {# characters}}', {
    limit,
  });
}

function refusalDetail(refusal: Refusal): string | null {
  const hasOwnText = folderRefusalText(refusal) !== null;
  if (!hasOwnText) {
    return said(refusal.code);
  }
  const { cause } = refusal.details;
  const isCauseNamed = CODES_WITH_CAUSE.includes(refusal.code) && typeof cause === 'string';
  return isCauseNamed ? said(cause) : null;
}
