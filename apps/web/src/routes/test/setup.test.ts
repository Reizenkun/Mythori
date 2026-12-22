import { FOLDER_REFUSALS } from '@mythori/shared/contract/location.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import { describe, expect, test } from 'vitest';
import type { ApiAnswer, ApiFailure, Refusal } from '../../lib/types/api.ts';
import { createSetup, OPENING_LIMIT_MS, OPENING_STEP_MS } from '../tools/setup.svelte.ts';
import type { SetupNote, SetupState } from '../types/setup.ts';

type Answer = ApiAnswer<LocationAnswer>;
type Next = Answer | Promise<Answer>;

const SUGGESTED = 'C:\\Mythori\\data';
const FOLDER = 'C:\\data';
const WAIT = `wait ${OPENING_STEP_MS}`;

const NEEDED = ok({ state: 'needed', suggested: SUGGESTED, earlier: null });
const OPENING = ok({ state: 'opening', folder: FOLDER });
const READY = ok({ state: 'ready', folder: FOLDER });
const NOT_OPENED = ok({ state: 'failed', folder: FOLDER, reason: 'the disk is full' });
const NEVER: Promise<Answer> = new Promise(() => {});
// Far more reads than the limit leaves room for, yet not without an end: a poll that never stops
// takes no macrotask here, so vitest's own time limit could not end it.
const ENDLESS_OPENING: Next[] = Array.from({ length: 2_000 }, () => OPENING);

const ASKING_SUGGESTED = asking(SUGGESTED);
const ASKING_AFTER_FAILURE: SetupState = {
  step: 'asking',
  text: FOLDER,
  note: { kind: 'open_failed', folder: FOLDER, reason: 'the disk is full' },
  isSending: false,
};

const UNEXPECTED: Refusal = { httpStatus: 500, code: 'server.unexpected', details: {} };
const NOT_ASKED: Refusal = { httpStatus: 409, code: 'location.not_asked', details: {} };

const FAILURES: ApiFailure[] = [
  { kind: 'no_backend', failure: { code: 'ended', detail: 'exit code 1' } },
  { kind: 'unreachable' },
  { kind: 'timeout' },
  { kind: 'aborted' },
  { kind: 'unreadable', httpStatus: 502 },
  { kind: 'invalid_call', part: 'answer' },
];

function ok(value: LocationAnswer): Answer {
  return { status: 'ok', value };
}

function refused(refusal: Refusal): Answer {
  return { status: 'refused', refusal };
}

function failed(failure: ApiFailure): Answer {
  return { status: 'failed', failure };
}

function asking(text: string): SetupState {
  return { step: 'asking', text, note: null, isSending: false };
}

function askingAgain(text: string, note: SetupNote): SetupState {
  return { step: 'asking', text, note, isSending: false };
}

// Gives the answers one by one. A call past the last one is a fault, and it must not hang the test.
function inTurn(answers: Next[]): () => Next {
  const left = [...answers];
  return () => {
    const answer = left.shift();
    if (answer === undefined) {
      throw new Error('a door was used more often than the test has answers for');
    }
    return answer;
  };
}

// The doors of a test, what was asked of them, in order, and the clock, which only a wait moves.
function fakeDoors(reads: Next[], choices: Next[] = []) {
  const nextRead = inTurn(reads);
  const nextChoice = inTurn(choices);
  const asked: string[] = [];
  const clock = { now: 1_000 };
  const doors = {
    location: async (): Promise<Answer> => {
      asked.push('read');
      return nextRead();
    },
    choose: async (folder: string): Promise<Answer> => {
      asked.push(`choose ${folder}`);
      return nextChoice();
    },
    wait: async (ms: number): Promise<void> => {
      asked.push(`wait ${ms}`);
      clock.now += ms;
    },
    now: () => clock.now,
  };
  return { doors, asked, clock };
}

// A macrotask runs after every promise reaction queued so far.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

// A setup that asks for a folder, with this text in its field.
async function askingSetup(text: string, choices: Next[], laterReads: Next[] = []) {
  const fake = fakeDoors([NEEDED, ...laterReads], choices);
  const setup = createSetup(fake.doors);
  await setup.start();
  setup.edit(text);
  fake.asked.length = 0;
  return { ...fake, setup };
}

const OTHER_STEPS: { step: SetupState['step']; reads: Next[] }[] = [
  { step: 'loading', reads: [NEVER] },
  { step: 'opening', reads: [OPENING, NEVER] },
  { step: 'slow', reads: ENDLESS_OPENING },
  { step: 'stuck', reads: [failed({ kind: 'timeout' })] },
  { step: 'ready', reads: [READY] },
];

async function setupAt(step: SetupState['step'], reads: Next[]) {
  const fake = fakeDoors(reads, [READY]);
  const setup = createSetup(fake.doors);
  setup.start();
  await settle();
  expect(setup.state.step).toBe(step);
  return { ...fake, setup };
}

describe('start()', () => {
  test.each<{ name: string; answer: Answer; state: SetupState }>([
    { name: 'a folder that is open', answer: READY, state: { step: 'ready' } },
    { name: 'no choice yet', answer: NEEDED, state: ASKING_SUGGESTED },
    {
      name: 'an earlier folder that is gone',
      answer: ok({
        state: 'needed',
        suggested: SUGGESTED,
        earlier: { problem: 'folder_missing', folder: 'D:\\old' },
      }),
      state: {
        step: 'asking',
        text: SUGGESTED,
        note: { kind: 'earlier_missing', folder: 'D:\\old' },
        isSending: false,
      },
    },
    {
      name: 'an earlier choice that cannot be read',
      answer: ok({
        state: 'needed',
        suggested: SUGGESTED,
        earlier: { problem: 'record_unreadable', reason: 'not JSON' },
      }),
      state: {
        step: 'asking',
        text: SUGGESTED,
        note: { kind: 'earlier_unreadable', reason: 'not JSON' },
        isSending: false,
      },
    },
    { name: 'a folder that did not open', answer: NOT_OPENED, state: ASKING_AFTER_FAILURE },
    {
      name: 'a refusal',
      answer: refused(UNEXPECTED),
      state: { step: 'stuck', trouble: { kind: 'refused', refusal: UNEXPECTED } },
    },
  ])('$name', async ({ answer, state }) => {
    const { doors, asked } = fakeDoors([answer]);
    const setup = createSetup(doors);
    expect(setup.state).toEqual({ step: 'loading' });

    await setup.start();

    expect(setup.state).toEqual(state);
    expect(asked).toEqual(['read']);
  });

  test.each(FAILURES)('the failure $kind is kept as it came', async (failure) => {
    const { doors } = fakeDoors([failed(failure)]);
    const setup = createSetup(doors);

    await setup.start();

    expect(setup.state).toEqual({ step: 'stuck', trouble: { kind: 'failure', failure } });
  });

  test('the answer to an earlier start is dropped', async () => {
    const early = Promise.withResolvers<Answer>();
    const { doors } = fakeDoors([early.promise, NEEDED]);
    const setup = createSetup(doors);
    const first = setup.start();
    await setup.start();

    early.resolve(READY);
    await first;

    expect(setup.state).toEqual(ASKING_SUGGESTED);
  });
});

describe('edit()', () => {
  test('changes the text while a folder is asked for', async () => {
    const { setup } = await askingSetup('D:\\mine', []);

    expect(setup.state).toEqual(asking('D:\\mine'));
  });

  test.each(OTHER_STEPS)('changes nothing at the step $step', async ({ step, reads }) => {
    const { setup } = await setupAt(step, reads);
    const before = setup.state;

    setup.edit('D:\\mine');

    expect(setup.state).toEqual(before);
  });
});

describe('choose()', () => {
  test('a folder that opens leads to the page, read again after one wait', async () => {
    const { setup, asked } = await askingSetup(FOLDER, [OPENING], [READY]);

    await setup.choose();

    expect(setup.state).toEqual({ step: 'ready' });
    expect(asked).toEqual([`choose ${FOLDER}`, WAIT, 'read']);
  });

  test('a folder that does not open is asked for again with the reason', async () => {
    const { setup } = await askingSetup(FOLDER, [OPENING], [NOT_OPENED]);

    await setup.choose();

    expect(setup.state).toEqual(ASKING_AFTER_FAILURE);
  });

  test.each<Refusal>([
    ...FOLDER_REFUSALS.map((code) => ({ httpStatus: 422, code, details: { limit: 180 } })),
    { httpStatus: 500, code: 'location.not_recorded', details: { cause: 'EACCES' } },
    {
      httpStatus: 422,
      code: 'request.invalid',
      on: 'body',
      issues: [{ path: 'folder', message: 'Too big' }],
      details: {},
    },
  ])('the refusal $code keeps the text and is noted', async (refusal) => {
    const { setup, asked } = await askingSetup('D:\\mine', [refused(refusal)]);

    await setup.choose();

    expect(setup.state).toEqual({
      step: 'asking',
      text: 'D:\\mine',
      note: { kind: 'refused', refusal },
      isSending: false,
    });
    expect(asked).toEqual(['choose D:\\mine']);
  });

  test('a choice nobody asked for reads the location again and takes that answer', async () => {
    const { setup, asked } = await askingSetup(FOLDER, [refused(NOT_ASKED)], [READY]);

    await setup.choose();

    expect(setup.state).toEqual({ step: 'ready' });
    expect(asked).toEqual([`choose ${FOLDER}`, 'read']);
  });

  test.each([
    { name: 'needed', read: NEEDED },
    { name: 'not opened', read: NOT_OPENED },
  ])(
    'a choice that was not taken keeps the typed text and says so: the folder is $name',
    async ({ read }) => {
      const { setup, asked } = await askingSetup('D:\\mine', [refused(NOT_ASKED)], [read]);

      await setup.choose();

      expect(setup.state).toEqual(askingAgain('D:\\mine', { kind: 'not_taken' }));
      expect(asked).toEqual(['choose D:\\mine', 'read']);
    },
  );

  test('a choice that was not taken goes on to an opening that began meanwhile', async () => {
    const { setup, asked } = await askingSetup('D:\\mine', [refused(NOT_ASKED)], [OPENING, READY]);

    await setup.choose();

    expect(setup.state).toEqual({ step: 'ready' });
    expect(asked).toEqual(['choose D:\\mine', 'read', WAIT, 'read']);
  });

  test.each<{ name: string; read: Answer; note: SetupNote }>([
    {
      name: 'failed',
      read: failed({ kind: 'unreachable' }),
      note: { kind: 'failure', failure: { kind: 'unreachable' } },
    },
    {
      name: 'was refused',
      read: refused(UNEXPECTED),
      note: { kind: 'refused', refusal: UNEXPECTED },
    },
  ])(
    'a choice that was not taken and a read that $name keep the typed text',
    async ({ read, note }) => {
      const { setup } = await askingSetup('D:\\mine', [refused(NOT_ASKED)], [read]);

      await setup.choose();

      expect(setup.state).toEqual(askingAgain('D:\\mine', note));
    },
  );

  test('stop() drops the read that follows a choice not taken', async () => {
    const held = Promise.withResolvers<Answer>();
    const { setup, asked } = await askingSetup('D:\\mine', [refused(NOT_ASKED)], [held.promise]);
    setup.choose();
    await settle();
    expect(asked).toEqual(['choose D:\\mine', 'read']);

    setup.stop();
    held.resolve(READY);
    await settle();

    expect(setup.state).toMatchObject({ step: 'asking', text: 'D:\\mine', isSending: true });
  });

  test.each(FAILURES)('the failure $kind keeps the text and is noted', async (failure) => {
    const { setup } = await askingSetup('D:\\mine', [failed(failure)]);

    await setup.choose();

    expect(setup.state).toEqual(askingAgain('D:\\mine', { kind: 'failure', failure }));
  });

  test("a refusal's note stays while the user types, and goes with the next choice", async () => {
    const refusal: Refusal = {
      httpStatus: 422,
      code: 'location.not_writable',
      details: { cause: 'EPERM' },
    };
    const { setup } = await askingSetup('D:\\one', [refused(refusal), NEVER]);
    await setup.choose();

    setup.edit('D:\\two');
    expect(setup.state).toEqual(askingAgain('D:\\two', { kind: 'refused', refusal }));

    setup.choose();
    await settle();
    expect(setup.state).toEqual({
      step: 'asking',
      text: 'D:\\two',
      note: null,
      isSending: true,
    });
  });

  test.each([
    { name: 'blanks of a paste', text: ' \t C:\\data \r\n', sent: 'C:\\data' },
    { name: 'a form feed and a vertical tab', text: '\f\vC:\\my data\v\f', sent: 'C:\\my data' },
    { name: 'other white space', text: '\u00a0C:\\data\u3000', sent: '\u00a0C:\\data\u3000' },
  ])('$name: only ASCII white space at the ends is cut', async ({ text, sent }) => {
    const { setup, asked } = await askingSetup(text, [NEVER]);

    setup.choose();

    expect(asked).toEqual([`choose ${sent}`]);
    expect(setup.state).toMatchObject({ text: sent, isSending: true });
  });

  test.each(['', ' \t\r\n\f\v'])('the blank text %j is not sent', async (text) => {
    const { setup, asked } = await askingSetup(text, [READY]);

    await setup.choose();

    expect(asked).toEqual([]);
    expect(setup.state).toEqual(asking(text));
  });

  test('a second choice while the first is sent is ignored', async () => {
    const sent = Promise.withResolvers<Answer>();
    const { setup, asked } = await askingSetup(FOLDER, [sent.promise, READY]);
    const first = setup.choose();

    await setup.choose();
    sent.resolve(READY);
    await first;

    expect(asked).toEqual([`choose ${FOLDER}`]);
  });

  test('while the choice is sent the text does not change', async () => {
    const sent = Promise.withResolvers<Answer>();
    const { setup } = await askingSetup(FOLDER, [sent.promise]);
    const choosing = setup.choose();
    const sending: SetupState = { step: 'asking', text: FOLDER, note: null, isSending: true };
    expect(setup.state).toEqual(sending);

    setup.edit('D:\\other');
    expect(setup.state).toEqual(sending);

    sent.resolve(refused(UNEXPECTED));
    await choosing;
    expect(setup.state).toMatchObject({ text: FOLDER, isSending: false });
  });

  test.each(OTHER_STEPS)('sends nothing at the step $step', async ({ step, reads }) => {
    const { setup, asked } = await setupAt(step, reads);
    const before = [...asked];

    await setup.choose();

    expect(asked).toEqual(before);
    expect(setup.state.step).toBe(step);
  });
});

describe('following an opening', () => {
  test('a wait before each read until the folder is open', async () => {
    const { doors, asked } = fakeDoors([OPENING, OPENING, OPENING, READY]);
    const setup = createSetup(doors);

    await setup.start();

    expect(setup.state).toEqual({ step: 'ready' });
    expect(asked).toEqual(['read', WAIT, 'read', WAIT, 'read', WAIT, 'read']);
  });

  test.each<{ name: string; answer: Answer; state: SetupState }>([
    { name: 'a folder needed again', answer: NEEDED, state: ASKING_SUGGESTED },
    {
      name: 'a failure',
      answer: failed({ kind: 'timeout' }),
      state: { step: 'stuck', trouble: { kind: 'failure', failure: { kind: 'timeout' } } },
    },
    {
      name: 'a refusal',
      answer: refused(UNEXPECTED),
      state: { step: 'stuck', trouble: { kind: 'refused', refusal: UNEXPECTED } },
    },
  ])('$name ends it', async ({ answer, state }) => {
    const { doors, asked } = fakeDoors([OPENING, answer]);
    const setup = createSetup(doors);

    await setup.start();

    expect(setup.state).toEqual(state);
    expect(asked).toEqual(['read', WAIT, 'read']);
  });

  test('an opening without an end is slow at the limit, and nothing is read after it', async () => {
    const { doors, asked, clock } = fakeDoors(ENDLESS_OPENING);
    const startedAt = clock.now;
    const setup = createSetup(doors);

    await setup.start();
    const askedAtLimit = asked.length;
    await settle();

    expect(setup.state).toEqual({ step: 'slow', folder: FOLDER });
    expect(clock.now - startedAt).toBe(OPENING_LIMIT_MS);
    expect(asked).toHaveLength(askedAtLimit);
  });

  test('reads that take long count toward the limit', async () => {
    const { doors, asked, clock } = fakeDoors(ENDLESS_OPENING);
    const slowRead = (): Promise<Answer> => {
      clock.now += 30_000;
      return doors.location();
    };
    const setup = createSetup({ ...doors, location: slowRead });

    await setup.start();

    expect(setup.state).toEqual({ step: 'slow', folder: FOLDER });
    expect(asked.filter((entry) => entry === 'read').length).toBeLessThanOrEqual(7);
  });

  test('start() after the limit reads again', async () => {
    const { setup, asked } = await setupAt('slow', ENDLESS_OPENING);
    asked.length = 0;

    setup.start();

    expect(setup.state).toEqual({ step: 'loading' });
    expect(asked).toEqual(['read']);
  });

  test('a new start ends the poll that waits for its next read', async () => {
    const held = Promise.withResolvers<void>();
    const { doors, asked } = fakeDoors([OPENING, NEEDED, READY]);
    const setup = createSetup({ ...doors, wait: () => held.promise });
    const first = setup.start();
    await settle();
    expect(setup.state.step).toBe('opening');
    await setup.start();

    held.resolve();
    await first;

    expect(asked).toEqual(['read', 'read']);
    expect(setup.state).toEqual(ASKING_SUGGESTED);
  });

  test('a new start drops the answer the poll waits for', async () => {
    const early = Promise.withResolvers<Answer>();
    const { doors, asked } = fakeDoors([OPENING, early.promise, NEEDED]);
    const setup = createSetup(doors);
    const first = setup.start();
    await settle();
    expect(asked).toEqual(['read', WAIT, 'read']);
    await setup.start();

    early.resolve(READY);
    await first;

    expect(setup.state).toEqual(ASKING_SUGGESTED);
  });
});

describe('stop()', () => {
  test('ends the poll that waits for its next read', async () => {
    const held = Promise.withResolvers<void>();
    const { doors, asked } = fakeDoors([OPENING, READY]);
    const setup = createSetup({ ...doors, wait: () => held.promise });
    const first = setup.start();
    await settle();

    setup.stop();
    held.resolve();
    await first;

    expect(asked).toEqual(['read']);
    expect(setup.state).toEqual({ step: 'opening', folder: FOLDER });
  });

  test('drops the answer to a choice that is sent', async () => {
    const sent = Promise.withResolvers<Answer>();
    const { setup, asked } = await askingSetup(FOLDER, [sent.promise], [READY]);
    const choosing = setup.choose();
    const before = setup.state;

    setup.stop();
    sent.resolve(OPENING);
    await choosing;

    expect(setup.state).toEqual(before);
    expect(asked).toEqual([`choose ${FOLDER}`]);
  });
});
