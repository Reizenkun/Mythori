import { describe, expect, test } from 'vitest';
import type { RunControl } from '../../../../../runs/index.ts';
import {
  ASIDE_LIMIT,
  openRoles,
  readWaits,
  withoutWaiting,
} from '../../../../tools/dispatcher/pass/waiting-roles.ts';
import { createRegistry } from '../../../../tools/registry.ts';
import type { PassSetup, RoleWait, WaitingRoles } from '../../../../types/dispatcher.ts';
import {
  endless,
  faultList,
  gate,
  kindOf,
  recordingHub,
  runner,
  standInQueue,
  unhandledDuring,
  waitOf,
} from '../work-bench.ts';

// How long a reading waits. It starts at the reading, whose provider answers at once or never.
const WAIT_MS = 50;
// How long a call to the database may take before it is told: under the wait, so that a reading
// told by it would have been told before the wait runs out.
const CALL_LIMIT_MS = 10;

const WORKSPACE = '00000000-0000-4000-8000-00000000000a';

// How every message of a reading begins.
const ROLES = `the waiting roles of workspace ${WORKSPACE}`;

// An answer no message may show.
const SENTINEL = 'the-answer-itself';

const REGISTRY = createRegistry([
  kindOf('first', endless, { role: 'junior' }),
  kindOf('second', endless, { role: 'middle' }),
  kindOf('plain', endless),
]);

function unused(): never {
  throw new Error('a reading of the waiting roles makes no such call');
}

const CONTROL: RunControl = {
  start: unused,
  pause: unused,
  resume: unused,
  stop: unused,
  live: unused,
  liveOf: unused,
  end: unused,
};

/** A pass's setup, with no database, whose waiting roles the provider gives; and its faults. */
function setupOf(waiting: WaitingRoles) {
  const { faults, onFault } = faultList();
  const { queue } = standInQueue();
  const setup: PassSetup = {
    queue,
    control: CONTROL,
    registry: REGISTRY,
    runner: runner(queue, recordingHub().hub, onFault),
    limits: unused,
    waiting,
    limitsWaitMs: WAIT_MS,
    callLimitMs: CALL_LIMIT_MS,
    worker: 'loop',
    busy: new Set(),
    isLeading: () => true,
    nudge: () => {},
  };
  return { setup, faults };
}

/** A provider that gives the answer, typed past the compiler. */
function giving(answer: unknown): WaitingRoles {
  return async () => answer as readonly RoleWait[];
}

/** What the reading of the workspace throws; fails when it answers. */
async function thrownBy(setup: PassSetup): Promise<unknown> {
  return await readWaits(setup, WORKSPACE).then(
    (waits) => {
      throw new Error(`the reading answered with ${waits.length} holds`);
    },
    (thrown: unknown) => thrown,
  );
}

/**
 * A provider's answer that, as a query builder does, begins its work at each call of its then, and
 * counts them in begun. Typed as a promise, as a builder is.
 */
function lazyAnswer(work: () => Promise<RoleWait[]>): {
  answer: Promise<RoleWait[]>;
  begun: () => number;
} {
  let begun = 0;
  const thenable = {
    // biome-ignore lint/suspicious/noThenProperty: the provider gives a thenable that is no promise
    then: (onAnswer?: (value: RoleWait[]) => unknown, onError?: (reason: unknown) => unknown) => {
      begun += 1;
      return work().then(onAnswer, onError);
    },
  };
  return { answer: thenable as unknown as Promise<RoleWait[]>, begun: () => begun };
}

describe('the holds of the roles of a workspace', () => {
  test.each<{ given: string; answer: RoleWait[] }>([
    { given: 'an empty list', answer: [] },
    { given: 'one role that waits', answer: [waitOf('junior')] },
    {
      given: 'the list of all five roles, some of them on trial',
      answer: [
        waitOf('junior'),
        waitOf('middle', { failedJobIds: [7, Number.MAX_SAFE_INTEGER] }),
        waitOf('strong'),
        waitOf('uncensored', { failedJobIds: [] }),
        { ...waitOf('extraction_agent'), failedJobIds: [1] },
      ],
    },
  ])('$given is read as it is, of the workspace asked for', async ({ answer }) => {
    const asked: string[] = [];
    const { setup } = setupOf(async (workspaceId) => {
      asked.push(workspaceId);
      return answer;
    });

    expect(await readWaits(setup, WORKSPACE)).toEqual(answer);
    expect(asked).toEqual([WORKSPACE]);
  });

  test.each<{ given: string; answer: unknown; word: string }>([
    { given: 'null', answer: null, word: 'null' },
    { given: 'undefined', answer: undefined, word: 'undefined' },
    { given: 'an object', answer: { junior: SENTINEL }, word: 'object' },
    { given: 'a string', answer: SENTINEL, word: 'string' },
    { given: 'a number', answer: 3, word: 'number' },
  ])('$given is refused by its type, and not shown', async ({ answer, word }) => {
    const { setup } = setupOf(giving(answer));

    const thrown = await thrownBy(setup);

    expect(thrown).toStrictEqual(new Error(`${ROLES} are not an array: ${word}`));
    expect(String(thrown)).not.toContain(SENTINEL);
  });

  test.each<{ given: string; item: unknown; word: string }>([
    { given: 'text', item: SENTINEL, word: 'string' },
    { given: 'undefined', item: undefined, word: 'undefined' },
    { given: 'null', item: null, word: 'null' },
    { given: 'a list', item: [SENTINEL], word: 'an array' },
  ])('a list that holds $given is refused by the type of the item', async ({ item, word }) => {
    const { setup } = setupOf(giving([waitOf('junior'), item]));

    const thrown = await thrownBy(setup);

    expect(thrown).toStrictEqual(new Error(`${ROLES} hold an item that is not an object: ${word}`));
    expect(String(thrown)).not.toContain(SENTINEL);
  });

  const NO_FIELD = 'a field that is not text';
  const NO_ANSWER = 'an isWaiting that is not a boolean';
  const NO_LIST = 'failedJobIds that are not an array';
  const NO_ID = 'a job id that is not a whole number over 0';

  test.each<{ member: Record<string, unknown>; told: string }>([
    { member: { field: 3 }, told: `${NO_FIELD}: number` },
    { member: { field: undefined }, told: `${NO_FIELD}: undefined` },
    { member: { isWaiting: SENTINEL }, told: `${NO_ANSWER}: string` },
    { member: { isWaiting: undefined }, told: `${NO_ANSWER}: undefined` },
    { member: { failedJobIds: undefined }, told: `${NO_LIST}: undefined` },
    { member: { failedJobIds: { 0: 7 } }, told: `${NO_LIST}: object` },
    { member: { failedJobIds: [7, 1.5] }, told: `${NO_ID}: number` },
    { member: { failedJobIds: [0] }, told: `${NO_ID}: number` },
    { member: { failedJobIds: [2 ** 53] }, told: `${NO_ID}: number` },
    { member: { failedJobIds: [SENTINEL] }, told: `${NO_ID}: string` },
    { member: { failedJobIds: ['7'] }, told: `${NO_ID}: string` },
  ])('a hold with $member is refused by the type of the member', async ({ member, told }) => {
    const { setup } = setupOf(giving([{ ...waitOf('junior'), ...member }]));

    const thrown = await thrownBy(setup);

    expect(thrown).toStrictEqual(new Error(`${ROLES} hold ${told}`));
    expect(String(thrown)).not.toContain(SENTINEL);
  });

  test.each([
    { fields: ['Junior'] },
    { fields: [''] },
    { fields: ['junior '] },
    { fields: ['junior', 'reviewer'] },
    { fields: ['constructor'] },
    { fields: ['toString'] },
  ])(
    'holds of a field that names no model field are refused, and the text not shown: $fields',
    async ({ fields }) => {
      const { setup } = setupOf(giving(fields.map((field) => ({ ...waitOf('junior'), field }))));

      const thrown = await thrownBy(setup);

      expect((thrown as Error).message).toBe(`${ROLES} hold text that names no model field`);
    },
  );

  test.each<{ case: string; ask: (error: Error) => WaitingRoles }>([
    {
      case: 'throws at the call',
      ask: (error) => () => {
        throw error;
      },
    },
    { case: 'rejects', ask: (error) => () => Promise.reject(error) },
  ])('a provider that $case: its error is thrown on', async ({ ask }) => {
    const error = new Error('the roles could not be asked');
    const { setup } = setupOf(ask(error));

    expect(await thrownBy(setup)).toBe(error);
  });

  test('a provider that never answers: a throw that names the wait as it was at the call', async () => {
    const { setup } = setupOf(() => new Promise(() => {}));

    const reading = thrownBy(setup);
    setup.limitsWaitMs = 2 * WAIT_MS;

    expect(await reading).toStrictEqual(new Error(`${ROLES} did not come within ${WAIT_MS} ms`));
  });

  test('a reading that does not come fails at its own wait, and the limit of a call tells nothing', async () => {
    const { setup, faults } = setupOf(() => new Promise(() => {}));

    const thrown = await thrownBy(setup);

    expect((thrown as Error).message).toBe(`${ROLES} did not come within ${WAIT_MS} ms`);
    // Read after the wait ran out, past the limit of a call.
    expect(faults).toEqual([]);
  });

  test('a provider that rejects after the wait: the late rejection is heard', async () => {
    const late = Promise.withResolvers<RoleWait[]>();
    const { setup } = setupOf(() => late.promise);

    const rejections = await unhandledDuring(async () => {
      expect(await thrownBy(setup)).toBeInstanceOf(Error);
      late.reject(new Error('the roles could not be asked'));
    });

    expect(rejections).toEqual([]);
  });

  test('a list the provider changes after giving it does not change what was read', async () => {
    const failedJobIds = [7];
    const hold = waitOf('junior', { failedJobIds });
    const given: RoleWait[] = [hold];
    const { setup } = setupOf(async () => given);

    const waits = await readWaits(setup, WORKSPACE);
    failedJobIds.push(8);
    hold.isWaiting = true;
    given.push(waitOf('strong'));

    expect(waits).toEqual([{ field: 'junior', isWaiting: false, failedJobIds: [7] }]);
  });

  test('a provider that gives a plain list and no promise, typed past the compiler: read as its answer', async () => {
    const plain = [waitOf('junior')] as unknown as Promise<RoleWait[]>;
    const { setup } = setupOf(() => plain);

    expect(await readWaits(setup, WORKSPACE)).toEqual([waitOf('junior')]);
  });

  test('a thenable that begins its work at each then is begun once, and its answer read', async () => {
    const lazy = lazyAnswer(async () => [waitOf('junior')]);
    const { setup } = setupOf(() => lazy.answer);

    expect(await readWaits(setup, WORKSPACE)).toEqual([waitOf('junior')]);
    expect(lazy.begun()).toBe(1);
  });

  test('such a thenable that never answers: one throw at the wait, and begun once', async () => {
    const lazy = lazyAnswer(() => new Promise(() => {}));
    const { setup } = setupOf(() => lazy.answer);

    expect(await thrownBy(setup)).toStrictEqual(
      new Error(`${ROLES} did not come within ${WAIT_MS} ms`),
    );
    expect(lazy.begun()).toBe(1);
  });
});

describe('the kinds without those whose role waits', () => {
  test.each<{ what: string; waiting: ReadonlySet<string>; left: string[] }>([
    {
      what: 'a kind of a waiting role goes, one of another role and one with none stay',
      waiting: new Set(['junior']),
      left: ['second', 'plain'],
    },
    {
      what: 'a kind with no role stays, whatever the set holds for undefined',
      waiting: new Set<unknown>(['undefined', undefined]) as ReadonlySet<string>,
      left: ['first', 'second', 'plain'],
    },
    {
      what: 'an empty set takes none away',
      waiting: new Set(),
      left: ['first', 'second', 'plain'],
    },
  ])('$what', ({ waiting, left }) => {
    expect(withoutWaiting(REGISTRY, ['first', 'second', 'plain'], waiting)).toEqual(left);
  });

  test('a name that is not registered goes', () => {
    expect(withoutWaiting(REGISTRY, ['second', 'unregistered'], new Set())).toEqual(['second']);
  });
});

describe('the kinds open to a workspace', () => {
  const ALL = ['first', 'second', 'plain', 'unregistered'];

  async function openKinds(...asked: Parameters<typeof openRoles>): Promise<string[]> {
    return (await openRoles(...asked)).kinds;
  }

  test('the registered kinds whose role does not wait, read once for the workspace', async () => {
    const asked: string[] = [];
    const { setup } = setupOf(async (workspaceId) => {
      asked.push(workspaceId);
      return [waitOf('junior')];
    });

    expect(await openKinds(setup, WORKSPACE, ALL)).toEqual(['second', 'plain']);
    expect(asked).toEqual([WORKSPACE]);
  });

  test.each<{ what: string; kinds: string[]; open: string[] }>([
    { what: 'a kind with no role', kinds: ['plain', 'unregistered'], open: ['plain'] },
    { what: 'an unregistered name alone', kinds: ['unregistered'], open: [] },
    { what: 'an empty list', kinds: [], open: [] },
  ])('of $what nothing is read', async ({ kinds, open }) => {
    let calls = 0;
    const { setup } = setupOf(() => {
      calls += 1;
      throw new Error('the roles could not be asked');
    });

    expect(await openKinds(setup, WORKSPACE, kinds)).toEqual(open);
    expect(calls).toBe(0);
  });

  test('two calls each give the answer of their own reading', async () => {
    let waits = [waitOf('junior')];
    const { setup } = setupOf(async () => waits);

    expect(await openKinds(setup, WORKSPACE, ALL)).toEqual(['second', 'plain']);
    waits = [waitOf('middle')];
    expect(await openKinds(setup, WORKSPACE, ALL)).toEqual(['first', 'plain']);
  });

  test('a provider that rejects: its error is thrown on', async () => {
    const error = new Error('the roles could not be asked');
    const { setup } = setupOf(() => Promise.reject(error));

    await expect(openKinds(setup, WORKSPACE, ALL)).rejects.toBe(error);
  });

  test('the kinds given at the call are asked about, though the caller empties its list meanwhile', async () => {
    const answered = gate();
    const { setup } = setupOf(async () => {
      await answered.pass();
      return [waitOf('junior')];
    });
    const kinds = [...ALL];

    const opening = openKinds(setup, WORKSPACE, kinds);
    expect(answered.isEntered()).toBe(true);
    kinds.length = 0;
    answered.open();

    expect(await opening).toEqual(['second', 'plain']);
  });
});

describe('the roles on trial', () => {
  const ALL = ['first', 'second', 'plain'];

  test('are those whose hold does not wait: their kinds are open, and their jobs listed', async () => {
    const { setup } = setupOf(async () => [
      waitOf('junior', { failedJobIds: [9, 7] }),
      { ...waitOf('middle'), failedJobIds: [8] },
    ]);

    expect(await openRoles(setup, WORKSPACE, ALL)).toEqual({
      kinds: ['first', 'plain'],
      trials: [{ field: 'junior', jobIds: [9, 7] }],
    });
  });

  test('list the newest of their jobs, no more than a claim is to leave out', async () => {
    const failedJobIds = Array.from({ length: ASIDE_LIMIT + 1 }, (_, index) => index + 1);
    const { setup } = setupOf(async () => [waitOf('junior', { failedJobIds })]);

    const { trials } = await openRoles(setup, WORKSPACE, ALL);

    expect(ASIDE_LIMIT).toBe(1_000);
    expect(trials).toEqual([{ field: 'junior', jobIds: failedJobIds.slice(1) }]);
  });

  test('are none of a workspace with no hold', async () => {
    const { setup } = setupOf(async () => []);

    expect(await openRoles(setup, WORKSPACE, ALL)).toEqual({ kinds: ALL, trials: [] });
  });
});
