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

const ANSWERS = [
  { state: 'needed', suggested: FOLDER, missing: null },
  { state: 'needed', suggested: FOLDER, missing: 'D:\\gone' },
  { state: 'opening', folder: FOLDER },
  { state: 'ready', folder: FOLDER },
  { state: 'failed', folder: FOLDER, reason: 'initdb failed' },
];

const INVALID_ANSWERS = [
  { name: 'no state', answer: { folder: FOLDER } },
  { name: 'an unknown state', answer: { state: 'closed', folder: FOLDER } },
  { name: 'needed without the suggested folder', answer: { state: 'needed', missing: null } },
  { name: 'needed without the missing folder', answer: { state: 'needed', suggested: FOLDER } },
  {
    name: 'needed with a number for the suggested folder',
    answer: { state: 'needed', suggested: 5, missing: null },
  },
  { name: 'opening without the folder', answer: { state: 'opening' } },
  { name: 'ready without the folder', answer: { state: 'ready' } },
  { name: 'ready with null for the folder', answer: { state: 'ready', folder: null } },
  { name: 'failed without the reason', answer: { state: 'failed', folder: FOLDER } },
  { name: 'failed without the folder', answer: { state: 'failed', reason: 'initdb failed' } },
];

const INVALID_CHOICES = [
  { name: 'no folder', choice: {} },
  { name: 'a number for the folder', choice: { folder: 5 } },
  { name: 'an empty folder', choice: { folder: '' } },
  { name: 'a folder of spaces only', choice: { folder: '   ' } },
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
  test('trims the folder', () => {
    expect(locationChoice.parse({ folder: `  ${FOLDER}\t` })).toEqual({ folder: FOLDER });
  });

  test(`takes a folder of ${MAX_FOLDER_TEXT} characters, counted after the trim`, () => {
    const longest = 'x'.repeat(MAX_FOLDER_TEXT);
    expect(locationChoice.parse({ folder: longest })).toEqual({ folder: longest });
    expect(locationChoice.parse({ folder: ` ${longest} ` })).toEqual({ folder: longest });
  });

  test.each(INVALID_CHOICES)('refuses a choice with $name', ({ choice }) => {
    expect(locationChoice.safeParse(choice).success).toBe(false);
  });
});
