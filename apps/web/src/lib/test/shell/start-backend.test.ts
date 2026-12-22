import { afterEach, describe, expect, test, vi } from 'vitest';
import { startBackend } from '../../tools/shell/index.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

// First in the file, so that nothing of a fake shell is left: a call that reached for the IPC
// here would fail as call_failed.
test('without the desktop program startBackend answers needs_program', async () => {
  expect(await startBackend()).toEqual({ status: 'needs_program' });
});

describe('startBackend', () => {
  afterEach(() => {
    removeFakeShell();
  });

  test("asks the shell for start_backend, and the shell's null is done", async () => {
    const answer = vi.fn(() => null);
    fakeShell(answer);

    expect(await startBackend()).toEqual({ status: 'done', value: null });
    expect(answer.mock.calls).toEqual([['start_backend', {}]]);
  });

  test.each([undefined, false, 0, '', 'started', {}])(
    'the answer %j fails as bad_answer',
    async (answer) => {
      fakeShell(() => answer);

      expect(await startBackend()).toMatchObject({
        status: 'failed',
        failure: { code: 'bad_answer' },
      });
    },
  );

  test('a refusal passes with its code', async () => {
    const failure = { code: 'stopped', detail: 'the program is closing' };
    fakeShell(() => Promise.reject(failure));

    expect(await startBackend()).toEqual({ status: 'failed', failure });
  });
});
