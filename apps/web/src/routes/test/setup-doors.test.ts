import { afterEach, beforeEach, expect, test } from 'vitest';
import { stubFetch } from '../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../lib/test/fakes/fake-shell.ts';
import { windowDoors } from '../tools/setup-doors.ts';

const LOCATION_URL = 'http://127.0.0.1:4100/api/location';
const OPENING = { state: 'opening', folder: 'C:\\x' };

beforeEach(() => {
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(() => {
  removeFakeShell();
});

test('location() reads where the data folder stands', async () => {
  const calls = stubFetch(() => Response.json(OPENING));

  expect(await windowDoors().location()).toEqual({ status: 'ok', value: OPENING });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ url: LOCATION_URL, method: 'GET', body: null });
});

test('choose() posts the folder', async () => {
  const calls = stubFetch(() => Response.json(OPENING));

  expect(await windowDoors().choose('C:\\x')).toEqual({ status: 'ok', value: OPENING });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    url: LOCATION_URL,
    method: 'POST',
    body: '{"folder":"C:\\\\x"}',
  });
});
