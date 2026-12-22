// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../lib/test/languages/is-in-script.ts';
import { apiFailureText, refusalText } from '../../lib/tools/failure-text/index.ts';
import type { ApiFailure, Refusal } from '../../lib/types/api.ts';
import { noteDetail, noteText, troubleDetail, troubleText } from '../tools/setup-text.ts';
import type { SetupNote, SetupTrouble } from '../types/setup.ts';

const UNKNOWN = refusal('request.invalid');
const NOT_CHECKED = 'The data folder could not be checked';
const TRANSLATED = ['ru', 'ko', 'zh-Hans'] as const;

// Every failure that has a text of its own, and what it holds beside the text.
const FAILURES: { failure: ApiFailure; detail: string | null }[] = [
  { failure: noBackend('exit code 1'), detail: 'exit code 1' },
  { failure: { kind: 'unreachable' }, detail: null },
  { failure: { kind: 'timeout' }, detail: null },
  { failure: { kind: 'unreadable', httpStatus: 502 }, detail: '502' },
  { failure: { kind: 'invalid_call', part: 'answer' }, detail: null },
];

function noBackend(detail: string): ApiFailure {
  return { kind: 'no_backend', failure: { code: 'ended', detail } };
}

function refusal(code: string, details: Refusal['details'] = {}): Refusal {
  return { httpStatus: 422, code, details };
}

function refused(code: string, details?: Refusal['details']): SetupNote {
  return { kind: 'refused', refusal: refusal(code, details) };
}

beforeEach(() => {
  setLocale('en');
});

describe('noteText', () => {
  test.each<{ note: SetupNote; text: string }>([
    {
      note: { kind: 'earlier_missing', folder: 'D:\\old' },
      text: 'The folder chosen earlier was not found',
    },
    {
      note: { kind: 'earlier_unreadable', reason: 'not JSON' },
      text: 'The earlier choice could not be read',
    },
    {
      note: { kind: 'open_failed', folder: 'D:\\old', reason: 'the disk is full' },
      text: 'The data in this folder did not open',
    },
    { note: { kind: 'not_taken' }, text: 'This folder was not checked, try again' },
    {
      note: { kind: 'failure', failure: { kind: 'aborted' } },
      text: 'Mythori could not check this folder',
    },
  ])('$note.kind', ({ note, text }) => {
    expect(noteText(note)).toBe(text);
  });

  test.each([
    { code: 'location.not_absolute', text: 'Enter the full path, starting with the drive' },
    { code: 'location.bad_name', text: 'The path holds a name Windows does not allow' },
    { code: 'location.too_long', text: 'The path is too long' },
    {
      code: 'location.program_folder',
      text: 'Mythori keeps its own files here, choose another folder',
    },
    { code: 'location.service_folder', text: 'Choose a folder outside the program settings' },
    { code: 'location.not_a_folder', text: 'Part of this path is a file, not a folder' },
    { code: 'location.not_writable', text: 'Mythori cannot write to this folder' },
    { code: 'location.not_checked', text: 'Mythori could not check this folder' },
    { code: 'location.not_recorded', text: 'Mythori could not save the choice' },
  ])('the refusal $code', ({ code, text }) => {
    expect(noteText(refused(code))).toBe(text);
  });

  test.each([
    { limit: 180, text: 'The path is longer than 180 characters' },
    { limit: 1, text: 'The path is longer than 1 character' },
  ])('a path too long names the limit $limit', ({ limit, text }) => {
    expect(noteText(refused('location.too_long', { limit }))).toBe(text);
  });

  test.each([
    { name: 'a text', details: { limit: '180' } },
    { name: 'NaN', details: { limit: Number.NaN } },
    { name: 'infinite', details: { limit: Number.POSITIVE_INFINITY } },
    { name: 'null', details: { limit: null } },
    { name: 'an object', details: { limit: { characters: 180 } } },
    { name: 'missing', details: {} },
  ])('a limit that is $name is not named', ({ details }) => {
    expect(noteText(refused('location.too_long', details))).toBe('The path is too long');
  });

  test.each(TRANSLATED)('in %s the limit is named in its script', (language) => {
    setLocale(language);

    const text = noteText(refused('location.too_long', { limit: 180 }));

    expect(text).toContain('180');
    expect(isInScript(language, text)).toBe(true);
  });

  test.each(FAILURES)('the failure $failure.kind reads as it does for a trouble', ({ failure }) => {
    expect(noteText({ kind: 'failure', failure })).toBe(troubleText({ kind: 'failure', failure }));
  });

  test.each(TRANSLATED)('in %s a choice that was not taken is told in its script', (language) => {
    setLocale(language);

    expect(isInScript(language, noteText({ kind: 'not_taken' }))).toBe(true);
  });

  test('a code with no text of its own gets the general text of a refusal', () => {
    expect(noteText({ kind: 'refused', refusal: UNKNOWN })).toBe(refusalText(UNKNOWN));
  });
});

describe('noteDetail', () => {
  test.each<{ note: SetupNote; detail: string }>([
    { note: { kind: 'earlier_missing', folder: 'D:\\old' }, detail: 'D:\\old' },
    { note: { kind: 'earlier_unreadable', reason: 'not JSON' }, detail: 'not JSON' },
    {
      note: { kind: 'open_failed', folder: 'D:\\old', reason: 'the disk is full' },
      detail: 'the disk is full',
    },
  ])('$note.kind', ({ note, detail }) => {
    expect(noteDetail(note)).toBe(detail);
  });

  test.each(['location.not_writable', 'location.not_checked', 'location.not_recorded'])(
    '%s: the cause when it is a text',
    (code) => {
      expect(noteDetail(refused(code, { cause: 'EPERM' }))).toBe('EPERM');
      for (const cause of [5, { code: 'EPERM' }, null]) {
        expect(noteDetail(refused(code, { cause }))).toBeNull();
      }
      expect(noteDetail(refused(code))).toBeNull();
    },
  );

  test.each<{ name: string; note: SetupNote }>([
    { name: 'a refusal that says it all', note: refused('location.too_long', { limit: 180 }) },
    { name: 'a choice that was not taken', note: { kind: 'not_taken' } },
    { name: 'a request the page stopped', note: { kind: 'failure', failure: { kind: 'aborted' } } },
  ])('$name has none', ({ note }) => {
    expect(noteDetail(note)).toBeNull();
  });

  test.each(FAILURES)('the failure $failure.kind has the detail $detail', ({ failure, detail }) => {
    expect(noteDetail({ kind: 'failure', failure })).toBe(detail);
  });

  test('a code with no text of its own is the detail', () => {
    expect(noteDetail({ kind: 'refused', refusal: UNKNOWN })).toBe('request.invalid');
  });
});

describe('a trouble', () => {
  test.each(FAILURES)('the failure $failure.kind', ({ failure, detail }) => {
    const text = troubleText({ kind: 'failure', failure });

    expect(text).toBe(apiFailureText(failure));
    expect(text).not.toBe(NOT_CHECKED);
    expect(troubleDetail({ kind: 'failure', failure })).toBe(detail);
  });

  test('a failure with no text of its own gets the general one', () => {
    const trouble = { kind: 'failure', failure: { kind: 'aborted' } } as const;

    expect(troubleText(trouble)).toBe(NOT_CHECKED);
    expect(troubleDetail(trouble)).toBeNull();
  });

  test('a refusal has its general text, and its code is the detail', () => {
    const trouble = { kind: 'refused', refusal: UNKNOWN } as const;

    expect(troubleText(trouble)).toBe(refusalText(UNKNOWN));
    expect(troubleDetail(trouble)).toBe('request.invalid');
  });
});

describe('a blank detail is none', () => {
  test.each<{ name: string; trouble: SetupTrouble }>([
    { name: 'the empty detail of the shell', trouble: { kind: 'failure', failure: noBackend('') } },
    { name: 'its blank detail', trouble: { kind: 'failure', failure: noBackend(' \n ') } },
    { name: 'the empty code of a refusal', trouble: { kind: 'refused', refusal: refusal('') } },
  ])('of a trouble: $name', ({ trouble }) => {
    expect(troubleDetail(trouble)).toBeNull();
  });

  test.each<{ name: string; note: SetupNote }>([
    { name: 'an empty cause', note: refused('location.not_writable', { cause: '' }) },
    { name: 'a blank cause', note: refused('location.not_writable', { cause: ' \n ' }) },
    { name: 'an empty code', note: refused('') },
    { name: 'an empty reason', note: { kind: 'open_failed', folder: 'D:\\old', reason: '' } },
    { name: 'an empty folder', note: { kind: 'earlier_missing', folder: '' } },
    { name: 'an empty reason to read', note: { kind: 'earlier_unreadable', reason: '' } },
    { name: 'the empty detail of the shell', note: { kind: 'failure', failure: noBackend('') } },
  ])('of a note: $name', ({ note }) => {
    expect(noteDetail(note)).toBeNull();
  });
});
