import { describe, expect, test } from 'vitest';
import {
  helloAnswer,
  MACHINE_CONTRACT,
  MACHINE_EVENTS_PATH,
  MACHINE_HELLO_PATH,
  machineHello,
} from '../../src/contract/machine-link.ts';

const MACHINE_PREFIX = '/machine/';

const HELLO = { programVersion: '0.4.0', system: 'windows-x64', contract: MACHINE_CONTRACT };
const LONGEST = 'x'.repeat(64);
const TOO_LONG = 'x'.repeat(65);

const invalidHellos = [
  { name: 'no program version', hello: { system: HELLO.system, contract: HELLO.contract } },
  { name: 'no system', hello: { programVersion: HELLO.programVersion, contract: HELLO.contract } },
  { name: 'no contract', hello: { programVersion: HELLO.programVersion, system: HELLO.system } },
  { name: 'a number for the program version', hello: { ...HELLO, programVersion: 7 } },
  { name: 'a number for the system', hello: { ...HELLO, system: 7 } },
  { name: 'an empty program version', hello: { ...HELLO, programVersion: '' } },
  { name: 'an empty system', hello: { ...HELLO, system: '' } },
  { name: 'a program version of 65 characters', hello: { ...HELLO, programVersion: TOO_LONG } },
  { name: 'a system of 65 characters', hello: { ...HELLO, system: TOO_LONG } },
  { name: 'the contract 0', hello: { ...HELLO, contract: 0 } },
  { name: 'the contract 1.5', hello: { ...HELLO, contract: 1.5 } },
  { name: 'the contract "1"', hello: { ...HELLO, contract: '1' } },
];

test('the hello path and the events path differ, and both lie under /machine/', () => {
  expect(MACHINE_HELLO_PATH).not.toBe(MACHINE_EVENTS_PATH);
  expect(MACHINE_HELLO_PATH.startsWith(MACHINE_PREFIX)).toBe(true);
  expect(MACHINE_EVENTS_PATH.startsWith(MACHINE_PREFIX)).toBe(true);
});

describe('machineHello', () => {
  test('takes a whole hello, texts of 64 characters included', () => {
    const longest = { ...HELLO, programVersion: LONGEST, system: LONGEST };
    expect(machineHello.parse(HELLO)).toEqual(HELLO);
    expect(machineHello.parse(longest)).toEqual(longest);
  });

  test('drops an extra key', () => {
    expect(machineHello.parse({ ...HELLO, extra: 1 })).toEqual(HELLO);
  });

  test.each(invalidHellos)('refuses a hello with $name', ({ hello }) => {
    expect(machineHello.safeParse(hello).success).toBe(false);
  });
});

describe('helloAnswer', () => {
  test.each([
    { compatible: true },
    { compatible: false, reason: 'machine_older' },
    { compatible: false, reason: 'machine_newer' },
  ])('takes %j', (answer) => {
    expect(helloAnswer.parse(answer)).toEqual(answer);
  });

  test.each([{ compatible: false }, { compatible: false, reason: 'machine_lost' }])(
    'refuses %j',
    (answer) => {
      expect(helloAnswer.safeParse(answer).success).toBe(false);
    },
  );
});
