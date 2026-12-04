import { describe, expect, test } from 'vitest';
import {
  DATABASE_FAILED,
  DATABASE_OPENING,
  FOLDER_REFUSALS,
  LOCATION_NEEDED,
  LOCATION_NOT_ASKED,
  LOCATION_NOT_RECORDED,
  LOCATION_PATH,
  locationAnswer,
  locationChoice,
  MAX_FOLDER_TEXT,
} from '../../src/contract/location.ts';

const FOLDER = 'C:\\Mythori\\data';
const GONE = 'D:\\gone';
const UNREADABLE = 'data-folder.json is not JSON';

// The question as an earlier shape of the answer had it, with the missing folder of its own.
const OLD_NEEDED = { state: 'needed', suggested: FOLDER, missing: null };

const ANSWERS = [
  { state: 'needed', suggested: FOLDER, earlier: null },
  { state: 'needed', suggested: FOLDER, earlier: { problem: 'folder_missing', folder: GONE } },
  {
    state: 'needed',
    suggested: FOLDER,
    earlier: { problem: 'record_unreadable', reason: UNREADABLE },
  },
  { state: 'opening', folder: FOLDER },
  { state: 'ready', folder: FOLDER },
  { state: 'failed', folder: FOLDER, reason: 'initdb failed' },
];

const INVALID_ANSWERS = [
  { name: 'no state', answer: { folder: FOLDER } },
  { name: 'an unknown state', answer: { state: 'closed', folder: FOLDER } },
  { name: 'needed without the suggested folder', answer: { state: 'needed', earlier: null } },
  {
    name: 'needed with a number for the suggested folder',
    answer: { state: 'needed', suggested: 5, earlier: null },
  },
  // The four below carry the field an earlier shape had, so the earlier choice alone refuses them.
  { name: 'needed without the earlier choice', answer: { ...OLD_NEEDED } },
  {
    name: 'needed with an unknown problem of the earlier choice',
    answer: { ...OLD_NEEDED, earlier: { problem: 'folder_gone', folder: GONE } },
  },
  {
    name: 'needed with a missing folder that is not named',
    answer: { ...OLD_NEEDED, earlier: { problem: 'folder_missing' } },
  },
  {
    name: 'needed with an unreadable record without its reason',
    answer: { ...OLD_NEEDED, earlier: { problem: 'record_unreadable' } },
  },
  { name: 'opening without the folder', answer: { state: 'opening' } },
  { name: 'ready without the folder', answer: { state: 'ready' } },
  { name: 'ready with null for the folder', answer: { state: 'ready', folder: null } },
  { name: 'failed without the reason', answer: { state: 'failed', folder: FOLDER } },
  { name: 'failed without the folder', answer: { state: 'failed', reason: 'initdb failed' } },
];

// White space outside ASCII that a trim would take: a name may end in it, and the window keeps it.
const WIDE_SPACES = [
  { name: 'an ideographic space', space: '\u3000' },
  { name: 'a no-break space', space: '\u00a0' },
  { name: 'a byte order mark', space: '\ufeff' },
];

const INVALID_CHOICES = [
  { name: 'no folder', choice: {} },
  { name: 'a number for the folder', choice: { folder: 5 } },
  { name: 'an empty folder', choice: { folder: '' } },
  {
    name: `a folder of ${MAX_FOLDER_TEXT + 1} characters`,
    choice: { folder: 'x'.repeat(MAX_FOLDER_TEXT + 1) },
  },
];

test('the location lies under /api/', () => {
  expect(LOCATION_PATH.startsWith('/api/')).toBe(true);
});

test('every code of the location differs from every other', () => {
  const codes = [
    LOCATION_NEEDED,
    DATABASE_OPENING,
    DATABASE_FAILED,
    LOCATION_NOT_ASKED,
    LOCATION_NOT_RECORDED,
    ...FOLDER_REFUSALS,
  ];
  expect(new Set(codes).size).toBe(codes.length);
});

describe('locationAnswer', () => {
  test.each(ANSWERS)('takes %j', (answer) => {
    expect(locationAnswer.parse(answer)).toEqual(answer);
  });

  test.each(INVALID_ANSWERS)('refuses an answer with $name', ({ answer }) => {
    expect(locationAnswer.safeParse(answer).success).toBe(false);
  });
});

describe('locationChoice', () => {
  test.each(WIDE_SPACES)('keeps $name at the end of the folder', ({ space }) => {
    const folder = `${FOLDER}${space}`;
    expect(locationChoice.parse({ folder })).toEqual({ folder });
  });

  test('keeps the spaces around the folder', () => {
    const folder = `  ${FOLDER} `;
    expect(locationChoice.parse({ folder })).toEqual({ folder });
  });

  test(`takes a folder of ${MAX_FOLDER_TEXT} characters`, () => {
    const longest = 'x'.repeat(MAX_FOLDER_TEXT);
    expect(locationChoice.parse({ folder: longest })).toEqual({ folder: longest });
  });

  test.each(INVALID_CHOICES)('refuses a choice with $name', ({ choice }) => {
    expect(locationChoice.safeParse(choice).success).toBe(false);
  });
});
