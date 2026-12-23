import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type { RunAction } from '@mythori/shared/types/runs.ts';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { windowWorkDoors } from '../../tools/work-doors.ts';
import { snapshotOf } from '../fakes/snapshot.ts';

const TOKEN = '0123456789abcdef'.repeat(4);

function read(signal = new AbortController().signal) {
  return windowWorkDoors().snapshot(signal);
}

beforeEach(() => {
  fakeShell(() => ({ port: 4100, token: TOKEN }));
});

afterEach(() => {
  removeFakeShell();
});

test('the snapshot is asked at the address the shell gives, with the launch token', async () => {
  const snapshot = snapshotOf('running', 12);
  // The schema drops what it does not name: the answer went through it.
  const calls = stubFetch(() => Response.json({ ...snapshot, addedLater: true }));

  expect(await read()).toEqual({ status: 'ok', value: snapshot });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    url: 'http://127.0.0.1:4100/api/run',
    method: 'GET',
    body: null,
  });
  expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
});

test('an abort of its signal ends the call as aborted', async () => {
  const controller = new AbortController();
  const asked = Promise.withResolvers<void>();
  stubFetch(() => {
    asked.resolve();
    return new Promise(() => {});
  });
  const answer = read(controller.signal);
  await asked.promise;

  controller.abort();

  expect(await answer).toEqual({ status: 'failed', failure: { kind: 'aborted' } });
});

test('a broken snapshot is unreadable', async () => {
  stubFetch(() => Response.json({ ...snapshotOf('running'), run: { id: 1, state: 'sleeping' } }));

  expect(await read()).toEqual({
    status: 'failed',
    failure: { kind: 'unreadable', httpStatus: 200 },
  });
});

test('a snapshot refused with 500 is a refusal with its code', async () => {
  stubFetch(() => Response.json({ error: { code: 'server.unexpected' } }, { status: 500 }));

  expect(await read()).toEqual({
    status: 'refused',
    refusal: { httpStatus: 500, code: 'server.unexpected', details: {} },
  });
});

test.each<{ action: RunAction; url: string }>([
  { action: 'pause', url: 'http://127.0.0.1:4100/api/run/pause' },
  { action: 'stop', url: 'http://127.0.0.1:4100/api/run/stop' },
])('$action is posted without a body and names no content type', async ({ action, url }) => {
  const answer = { runId: 7, state: 'stopping' };
  const calls = stubFetch(() => Response.json({ ...answer, addedLater: true }));

  expect(await windowWorkDoors().act(action)).toEqual({ status: 'ok', value: answer });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ url, method: 'POST', body: null });
  expect(calls[0]?.headers.has('content-type')).toBe(false);
  expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
});

test('a broken answer to a command is unreadable', async () => {
  stubFetch(() => Response.json({ runId: 7, state: 'sleeping' }));

  expect(await windowWorkDoors().act('pause')).toEqual({
    status: 'failed',
    failure: { kind: 'unreadable', httpStatus: 200 },
  });
});
