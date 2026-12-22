import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { callShell, hasShell } from '../../tools/shell/call.ts';
import type { ShellAnswer } from '../../types/shell.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

const COMMAND = 'some_command';
const LIMIT_MS = 2_000;
const VALUE = { answer: 'the shell answered' };

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

// The call's answer once it has come, and null until then.
function startCall() {
  let answer: ShellAnswer<unknown> | null = null;
  const done = callShell(COMMAND, LIMIT_MS).then((value) => {
    answer = value;
    return value;
  });
  return { done, answer: () => answer };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

// First in the file, so that nothing of a fake shell is left: no window, no isTauri, no IPC.
describe('without the desktop program', () => {
  test('hasShell is false', () => {
    expect(hasShell()).toBe(false);
  });

  // A call that reached for the IPC here would find no window and fail as call_failed.
  test('callShell answers needs_program without reaching for the IPC', async () => {
    expect(await callShell(COMMAND, LIMIT_MS)).toEqual({ status: 'needs_program' });
  });
});

describe('callShell', () => {
  afterEach(() => {
    removeFakeShell();
  });

  test('hasShell is true under the fake shell', () => {
    fakeShell(() => VALUE);

    expect(hasShell()).toBe(true);
  });

  test.each([
    { name: 'no arguments', args: undefined, received: {} },
    { name: 'arguments', args: { after: 3, name: null }, received: { after: 3, name: null } },
  ])("passes on the shell's answer to a command with $name", async ({ args, received }) => {
    const answer = vi.fn(() => VALUE);
    fakeShell(answer);

    expect(await callShell(COMMAND, LIMIT_MS, args)).toEqual({ status: 'done', value: VALUE });
    expect(answer.mock.calls).toEqual([[COMMAND, received]]);
  });

  test.each([
    {
      name: "the shell's failure",
      rejection: { code: 'silent', detail: 'the backend gave no port within 30 s', extra: 1 },
      failure: { code: 'silent', detail: 'the backend gave no port within 30 s' },
    },
    {
      name: 'a string',
      rejection: 'command some_command not found',
      failure: { code: 'call_failed', detail: 'command some_command not found' },
    },
    {
      name: 'an Error',
      rejection: new Error('the IPC is gone'),
      failure: { code: 'call_failed', detail: 'the IPC is gone' },
    },
    {
      name: 'an object whose code is not a string',
      rejection: { code: 7, detail: 'a detail' },
      failure: { code: 'call_failed', detail: '' },
    },
    { name: 'a number', rejection: 42, failure: { code: 'call_failed', detail: '' } },
    { name: 'undefined', rejection: undefined, failure: { code: 'call_failed', detail: '' } },
  ])('a rejection with $name fails with $failure.code', async ({ rejection, failure }) => {
    fakeShell(() => Promise.reject(rejection));

    expect(await callShell(COMMAND, LIMIT_MS)).toEqual({ status: 'failed', failure });
  });

  test.each([
    { name: 'an answer', settleLate: (late: PromiseWithResolvers<unknown>) => late.resolve(VALUE) },
    {
      name: 'a rejection',
      settleLate: (late: PromiseWithResolvers<unknown>) => late.reject(new Error('too late')),
    },
  ])(
    'no answer within the limit fails as no_answer, and $name after it changes nothing',
    async ({ settleLate }) => {
      const late = Promise.withResolvers<unknown>();
      fakeShell(() => late.promise);
      const call = startCall();

      vi.advanceTimersByTime(LIMIT_MS - 1);
      await settle();
      expect(call.answer()).toBeNull();

      vi.advanceTimersByTime(1);
      await settle();
      const noAnswer = {
        status: 'failed',
        failure: {
          code: 'no_answer',
          detail: 'the shell gave no answer to some_command within 2 s',
        },
      };
      expect(call.answer()).toEqual(noAnswer);

      settleLate(late);
      await settle();
      expect(await call.done).toEqual(noAnswer);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each([
    { name: 'an answer', answer: () => VALUE },
    { name: 'a rejection', answer: () => Promise.reject('refused') },
  ])('the limit is cleared after $name', async ({ answer }) => {
    fakeShell(answer);

    await callShell(COMMAND, LIMIT_MS);

    expect(vi.getTimerCount()).toBe(0);
  });
});
