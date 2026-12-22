import { afterEach, describe, expect, test, vi } from 'vitest';
import { backendAddress } from '../../tools/shell/index.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

const PORT = 4100;
const TOKEN = '0123456789abcdef'.repeat(4);

const BAD_ANSWERS = [
  { name: 'no object', answer: null },
  { name: 'port 0', answer: { port: 0, token: TOKEN } },
  { name: 'port 65536', answer: { port: 65_536, token: TOKEN } },
  { name: 'port 1.5', answer: { port: 1.5, token: TOKEN } },
  { name: 'a port in a string', answer: { port: String(PORT), token: TOKEN } },
  { name: 'no port', answer: { token: TOKEN } },
  { name: 'a token that is not a string', answer: { port: PORT, token: 1234 } },
  { name: 'a token of 63 characters', answer: { port: PORT, token: TOKEN.slice(1) } },
  { name: 'a token in upper case', answer: { port: PORT, token: TOKEN.toUpperCase() } },
];

// The tokens the bad answers carry, in whatever form.
const ANSWERED_TOKENS = [TOKEN, TOKEN.slice(1), TOKEN.toUpperCase()];

// First in the file, so that nothing of a fake shell is left: no window, no isTauri, no IPC. A
// call that reached for the IPC here would find no window and fail as call_failed.
describe('backendAddress without the desktop program', () => {
  test('answers needs_program without reaching for the IPC', async () => {
    expect(await backendAddress()).toEqual({ status: 'needs_program' });
  });
});

describe('backendAddress', () => {
  afterEach(() => {
    removeFakeShell();
  });

  test('asks the shell for backend_address', async () => {
    const answer = vi.fn(() => ({ port: PORT, token: TOKEN }));
    fakeShell(answer);

    await backendAddress();

    expect(answer.mock.calls).toEqual([['backend_address', {}]]);
  });

  test('gives the port and the token of a valid answer', async () => {
    fakeShell(() => ({ port: PORT, token: TOKEN }));

    expect(await backendAddress()).toEqual({ status: 'done', value: { port: PORT, token: TOKEN } });
  });

  test("passes on the shell's failure", async () => {
    const failure = { code: 'silent', detail: 'the backend gave no port within 30 s' };
    fakeShell(() => Promise.reject(failure));

    expect(await backendAddress()).toEqual({ status: 'failed', failure });
  });

  test.each(BAD_ANSWERS)('an answer with $name fails as bad_answer', async ({ answer }) => {
    fakeShell(() => answer);

    const address = await backendAddress();

    expect(address).toMatchObject({ status: 'failed', failure: { code: 'bad_answer' } });
  });

  test.each(BAD_ANSWERS)(
    'the detail of an answer with $name holds no token',
    async ({ answer }) => {
      fakeShell(() => answer);

      const address = await backendAddress();

      if (address.status !== 'failed') {
        expect.unreachable(`a bad answer gave ${address.status}`);
      }
      expect(address.failure.detail).not.toBe('');
      for (const token of ANSWERED_TOKENS) {
        expect(address.failure.detail).not.toContain(token);
      }
    },
  );
});
