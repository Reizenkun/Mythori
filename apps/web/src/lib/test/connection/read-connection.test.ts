import { getEventListeners } from 'node:events';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readConnection } from '../../tools/connection/index.ts';
import type { ConnectionAnswer } from '../../types/connection.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

const PORT = 4100;
const TOKEN = '0123456789abcdef'.repeat(4);

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

// First in the file, so that nothing of a fake shell is left: no window, no isTauri, no IPC.
describe('readConnection in a browser', () => {
  test("names the page's own origin, with no token", async () => {
    expect(await readConnection()).toEqual({
      status: 'ready',
      connection: { baseUrl: '', headers: {}, credentials: 'same-origin' },
    });
  });
});

describe('readConnection', () => {
  afterEach(() => {
    removeFakeShell();
  });

  test('inside the desktop program it names the backend on this machine and its token', async () => {
    fakeShell(() => ({ port: PORT, token: TOKEN }));

    expect(await readConnection()).toEqual({
      status: 'ready',
      connection: {
        baseUrl: 'http://127.0.0.1:4100',
        headers: { [LAUNCH_TOKEN_HEADER]: TOKEN },
        credentials: 'omit',
      },
    });
  });

  test("passes on the shell's failure", async () => {
    const failure = { code: 'exited', detail: 'the backend exited with code 3' };
    fakeShell(() => Promise.reject(failure));

    expect(await readConnection()).toEqual({ status: 'failed', failure });
  });

  test('asks the shell again at every call', async () => {
    const answer = vi.fn(() => ({ port: PORT, token: TOKEN }));
    fakeShell(answer);

    await readConnection();
    await readConnection();

    expect(answer).toHaveBeenCalledTimes(2);
  });
});

describe('readConnection with a signal', () => {
  afterEach(() => {
    removeFakeShell();
  });

  test('an aborted signal answers stopped without asking the shell', async () => {
    const shell = vi.fn(() => ({ port: PORT, token: TOKEN }));
    fakeShell(shell);
    const caller = new AbortController();
    caller.abort();

    expect(await readConnection(caller.signal)).toEqual({ status: 'stopped' });
    expect(shell).not.toHaveBeenCalled();
  });

  test('an abort while the shell is asked answers stopped at once', async () => {
    fakeShell(() => new Promise(() => {}));
    const caller = new AbortController();
    let answer: ConnectionAnswer | null = null;
    readConnection(caller.signal).then((value) => {
      answer = value;
    });
    await settle();

    caller.abort();
    await settle();

    expect(answer).toEqual({ status: 'stopped' });
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
  });

  test("a signal that does not abort gives the shell's answer and keeps no listener", async () => {
    fakeShell(() => ({ port: PORT, token: TOKEN }));
    const caller = new AbortController();

    expect(await readConnection(caller.signal)).toMatchObject({ status: 'ready' });
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
  });
});
