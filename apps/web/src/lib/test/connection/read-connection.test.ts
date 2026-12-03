import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/launch-token.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readConnection } from '../../tools/connection/index.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

const PORT = 4100;
const TOKEN = '0123456789abcdef'.repeat(4);

afterEach(() => {
  removeFakeShell();
});

describe('readConnection', () => {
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

  test("in a browser it names the page's own origin, with no token", async () => {
    fakeShell(() => ({ port: PORT, token: TOKEN }));
    vi.stubGlobal('isTauri', false);

    expect(await readConnection()).toEqual({
      status: 'ready',
      connection: { baseUrl: '', headers: {}, credentials: 'same-origin' },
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
