import { expect, test } from 'vitest';
import { MACHINE_EVENTS_PATH, MACHINE_HELLO_PATH } from '../../src/contract/machine-link.ts';

const MACHINE_PREFIX = '/machine/';

test('the hello path and the events path differ, and both lie under /machine/', () => {
  expect(MACHINE_HELLO_PATH).not.toBe(MACHINE_EVENTS_PATH);
  expect(MACHINE_HELLO_PATH.startsWith(MACHINE_PREFIX)).toBe(true);
  expect(MACHINE_EVENTS_PATH.startsWith(MACHINE_PREFIX)).toBe(true);
});
