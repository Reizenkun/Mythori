import { afterEach, describe, expect, test, vi } from 'vitest';
import { BACKEND_STATE_LIMIT_MS, backendState } from '../../tools/shell/backend-state.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

// Put into every bad answer that can hold it: no detail may repeat it.
const SENTINEL = 'sentinel-5d1f';

const RUNNING = { revision: 2, phase: 'running', failure: null };

const BAD_ANSWERS = [
  { name: 'null', answer: null },
  { name: 'a string', answer: SENTINEL },
  { name: 'a number', answer: 7 },
  { name: 'an array', answer: [SENTINEL] },
  { name: 'no revision', answer: { phase: 'running', failure: null, note: SENTINEL } },
  { name: 'a revision of -1', answer: { ...RUNNING, revision: -1, note: SENTINEL } },
  { name: 'a revision of 1.5', answer: { ...RUNNING, revision: 1.5, note: SENTINEL } },
  { name: 'a revision of 2 ** 53', answer: { ...RUNNING, revision: 2 ** 53, note: SENTINEL } },
  { name: 'a revision in a text', answer: { ...RUNNING, revision: `2${SENTINEL}` } },
  { name: 'an unknown phase', answer: { ...RUNNING, phase: SENTINEL } },
  { name: 'no failure', answer: { revision: 2, phase: 'running', note: SENTINEL } },
  { name: 'a failure that is a string', answer: { ...RUNNING, failure: SENTINEL } },
  { name: 'a failure with no detail', answer: { ...RUNNING, failure: { code: SENTINEL } } },
  {
    name: 'a failure whose code is a number',
    answer: { ...RUNNING, failure: { code: 7, detail: SENTINEL } },
  },
];

// First in the file, so that nothing of a fake shell is left: a call that reached for the IPC
// here would fail as call_failed.
test('without the desktop program backendState answers needs_program', async () => {
  expect(await backendState(null)).toEqual({ status: 'needs_program' });
});

describe('backendState', () => {
  afterEach(() => {
    removeFakeShell();
    vi.useRealTimers();
  });

  test.each([null, 0, 41])('asks the shell for backend_state after %s', async (after) => {
    const answer = vi.fn(() => RUNNING);
    fakeShell(answer);

    await backendState(after);

    expect(answer.mock.calls).toEqual([['backend_state', { after }]]);
  });

  test.each([
    { revision: 0, phase: 'stopped', failure: null },
    { revision: 1, phase: 'starting', failure: null },
    { revision: 2, phase: 'running', failure: null },
    { revision: 3, phase: 'stopping', failure: { code: 'job', detail: '1 process is left' } },
    { revision: 4, phase: 'stopped', failure: { code: 'port_line', detail: 'no port' } },
  ])('gives the state $phase of revision $revision', async (state) => {
    fakeShell(() => state);

    expect(await backendState(null)).toEqual({ status: 'done', value: state });
  });

  test.each(BAD_ANSWERS)(
    'an answer with $name fails as bad_answer and is not quoted',
    async ({ answer }) => {
      fakeShell(() => answer);

      const state = await backendState(null);

      if (state.status !== 'failed') {
        expect.unreachable(`a bad answer gave ${state.status}`);
      }
      expect(state.failure.code).toBe('bad_answer');
      expect(state.failure.detail).not.toBe('');
      expect(state.failure.detail).not.toContain(SENTINEL);
    },
  );

  test("passes on the shell's failure", async () => {
    const failure = { code: 'call_failed', detail: 'the waiting thread failed' };
    fakeShell(() => Promise.reject(failure));

    expect(await backendState(3)).toEqual({ status: 'failed', failure });
  });

  // The shell holds the call for 25 s when nothing changes.
  test('a call the shell holds for its whole wait is still answered', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const held = Promise.withResolvers<unknown>();
    fakeShell(() => held.promise);
    const state = backendState(2);

    vi.advanceTimersByTime(25_000);
    held.resolve(RUNNING);

    expect(BACKEND_STATE_LIMIT_MS).toBeGreaterThan(25_000);
    expect(await state).toEqual({ status: 'done', value: RUNNING });
  });
});
