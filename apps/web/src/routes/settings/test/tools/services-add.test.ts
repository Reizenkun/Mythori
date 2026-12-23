import { describe, expect, test } from 'vitest';
import { createServices } from '../../tools/services.svelte.ts';
import type { DraftText } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';
import { watched } from '../fakes/watched.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const UNREACHABLE = failed({ kind: 'unreachable' });
const REFUSED = refused(422, 'request.invalid');
const BROKEN = refused(500, 'server.unexpected');
const NOT_SENT = failed({ kind: 'no_backend', failure: { code: 'stopped', detail: '' } });

const FIRST = card({ id: FIRST_ID, name: 'First' });
const ADDED = card({ id: SECOND_ID, name: 'Added' });
const ADDED_WORKS = card({ ...ADDED, status: 'ok' });

function typed(changes: Partial<DraftText> = {}): DraftText {
  return { kind: 'anthropic', name: 'Added', address: '', key: 'a-key', ...changes };
}

function fresh() {
  const held = heldDoors();
  return { ...held, services: createServices(held.doors) };
}

// The services with one card on the page, and no reading out.
async function ready() {
  const all = fresh();
  all.services.load();
  await all.lists.give(0, ok([FIRST]));
  return all;
}

describe('an added service', () => {
  test('is sent as the schema gives it, and its card comes last', async () => {
    const { adds, drafts, services } = await ready();

    const adding = services.add(typed({ name: '  Added ', address: 'https://not.sent' }));
    expect(services.isAdding).toBe(true);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST] });
    await adds.give(0, ok(ADDED));

    expect(await adding).toEqual({ kind: 'added' });
    expect(drafts).toEqual([{ name: 'Added', kind: 'anthropic', baseUrl: null, apiKey: 'a-key' }]);
    expect(services.isAdding).toBe(false);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, ADDED] });
  });

  test('is told as added while its check is still out', async () => {
    const { adds, checks, checkedIds, lists, services } = await ready();

    const adding = services.add(typed());
    await adds.give(0, ok(ADDED));

    expect(await adding).toEqual({ kind: 'added' });
    expect(checkedIds).toEqual([SECOND_ID]);
    expect(services.busy).toEqual({ [SECOND_ID]: 'check' });
    await checks.give(0, ok(ADDED_WORKS));
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, ADDED_WORKS] });
    expect(lists.count).toBe(1);
  });

  test('is sent as it was when the add began', async () => {
    const { adds, drafts, services } = await ready();
    const text = typed();

    const adding = services.add(text);
    Object.assign(text, { name: '', key: '', kind: 'openai' });
    await adds.give(0, ok(ADDED));

    expect(await adding).toEqual({ kind: 'added' });
    expect(drafts).toEqual([{ name: 'Added', kind: 'anthropic', baseUrl: null, apiKey: 'a-key' }]);
  });

  test('leaves room for the next one', async () => {
    const { adds, services } = await ready();
    services.add(typed());
    await adds.give(0, REFUSED);

    services.add(typed());

    expect(adds.count).toBe(2);
    expect(services.isAdding).toBe(true);
  });
});

describe('an added service beside a list that may be old', () => {
  test.each([
    { name: 'is refused', answer: BROKEN },
    { name: 'is never sent', answer: NOT_SENT },
  ])('has it read again, also when the check of the service $name', async ({ answer }) => {
    const { adds, checks, lists, services } = await ready();
    services.reread();
    await lists.give(1, TIMEOUT);
    services.add(typed());
    await adds.give(0, ok(ADDED));

    await checks.give(0, answer);
    expect(services.stale).toEqual(TIMEOUT);
    expect(lists.count).toBe(3);
    await lists.give(2, ok([FIRST, ADDED]));

    expect(services.stale).toBeNull();
    expect(lists.count).toBe(3);
  });
});

describe('the names of the gone', () => {
  test('stay when the check of the added service starts by itself', async () => {
    const { adds, checks, lists, services } = await ready();
    services.add(typed());
    services.reread();
    await lists.give(1, ok([]));
    expect(services.gone).toEqual(['First']);

    await adds.give(0, ok(ADDED));

    expect(checks.count).toBe(1);
    expect(services.gone).toEqual(['First']);
  });

  test('go when an add is sent, and stay when a faulty draft sends nothing', async () => {
    const { adds, lists, services } = await ready();
    services.reread();
    await lists.give(1, ok([]));

    expect(await services.add(typed({ name: ' ' }))).toEqual({ kind: 'invalid', faults: ['name'] });
    expect(adds.count).toBe(0);
    expect(services.gone).toEqual(['First']);
    services.add(typed());

    expect(adds.count).toBe(1);
    expect(services.gone).toEqual([]);
  });
});

describe('nothing is sent', () => {
  test('of a faulty draft', async () => {
    const { adds, lists, services } = await ready();

    expect(await services.add(typed({ name: '', key: '' }))).toEqual({
      kind: 'invalid',
      faults: ['name', 'key_missing'],
    });

    expect(adds.count).toBe(0);
    expect(lists.count).toBe(1);
    expect(services.isAdding).toBe(false);
  });

  test('before the list is ready, and after it failed', async () => {
    const { adds, lists, services } = fresh();
    expect(await services.add(typed())).toEqual({ kind: 'busy' });
    services.load();
    expect(await services.add(typed())).toEqual({ kind: 'busy' });
    await lists.give(0, TIMEOUT);

    expect(await services.add(typed())).toEqual({ kind: 'busy' });

    expect(adds.count).toBe(0);
    expect(services.isAdding).toBe(false);
  });

  test('while another add is out', async () => {
    const { adds, services } = await ready();
    services.add(typed());

    expect(await services.add(typed({ name: 'Second' }))).toEqual({ kind: 'busy' });

    expect(adds.count).toBe(1);
    expect(services.isAdding).toBe(true);
  });

  test('after stop()', async () => {
    const { adds, services } = await ready();

    services.stop();

    expect(await services.add(typed())).toEqual({ kind: 'busy' });
    expect(adds.count).toBe(0);
  });
});

describe('an add that did not end well', () => {
  test.each([
    { name: 'a refusal', answer: REFUSED },
    {
      name: 'no backend',
      answer: failed({ kind: 'no_backend', failure: { code: 'stopped', detail: '' } }),
    },
    { name: 'a path that is none', answer: failed({ kind: 'invalid_call', part: 'path' }) },
    { name: 'a body that is none', answer: failed({ kind: 'invalid_call', part: 'body' }) },
  ])('$name: the service was not added, and nothing is asked', async ({ answer }) => {
    const { adds, checks, lists, services } = await ready();

    const adding = services.add(typed());
    await adds.give(0, answer);

    expect(await adding).toEqual({ kind: 'trouble', trouble: answer, isInDoubt: false });
    expect(services.isAdding).toBe(false);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST] });
    expect(services.notes).toEqual({});
    expect(checks.count).toBe(0);
    expect(lists.count).toBe(1);
  });

  test.each([
    { name: 'a timeout', answer: TIMEOUT },
    { name: 'a broken connection', answer: UNREACHABLE },
    { name: 'a request that was stopped', answer: failed({ kind: 'aborted' }) },
    {
      name: 'an answer that cannot be read',
      answer: failed({ kind: 'unreadable', httpStatus: 200 }),
    },
    {
      name: 'an answer its schema breaks on',
      answer: failed({ kind: 'invalid_call', part: 'answer' }),
    },
  ])('$name: the service may have been added', async ({ answer }) => {
    const { adds, checks, lists, services } = await ready();

    const adding = services.add(typed());
    await adds.give(0, answer);
    await lists.give(1, ok([FIRST]));

    expect(await adding).toEqual({ kind: 'trouble', trouble: answer, isInDoubt: true });
    expect(checks.count).toBe(0);
    expect(lists.count).toBe(2);
  });

  test('in doubt ends only when the list was read again', async () => {
    const { adds, lists, services } = await ready();

    const adding = services.add(typed());
    const seen = watched(adding);
    await adds.give(0, UNREACHABLE);
    expect(seen.isSettled).toBe(false);
    expect(services.isAdding).toBe(true);
    await lists.give(1, ok([FIRST, ADDED]));

    expect(await adding).toEqual({ kind: 'trouble', trouble: UNREACHABLE, isInDoubt: true });
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, ADDED] });
    expect(services.stale).toBeNull();
    expect(services.isAdding).toBe(false);
  });

  test('in doubt keeps its own trouble when the list cannot be read either', async () => {
    const { adds, lists, services } = await ready();

    const adding = services.add(typed());
    await adds.give(0, UNREACHABLE);
    await lists.give(1, TIMEOUT);

    expect(await adding).toEqual({ kind: 'trouble', trouble: UNREACHABLE, isInDoubt: true });
    expect(services.stale).toEqual(TIMEOUT);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST] });
    expect(services.isAdding).toBe(false);
  });
});

describe('an add after one without an answer', () => {
  // The services after an add without an answer; the list was not read since, and no reading is out.
  async function inDoubt() {
    const all = await ready();
    all.services.add(typed());
    await all.adds.give(0, TIMEOUT);
    await all.lists.give(1, TIMEOUT);
    return all;
  }

  test.each([
    { name: 'is refused', answer: BROKEN },
    { name: 'is never sent', answer: NOT_SENT },
  ])('leaves the doubt when it $name and the list was not read since', async ({ answer }) => {
    const { adds, lists, services } = await inDoubt();

    const adding = services.add(typed());
    await adds.give(1, answer);

    expect(await adding).toEqual({ kind: 'trouble', trouble: answer, isInDoubt: true });
    expect(lists.count).toBe(2);
  });

  test('ends the doubt for the next one when it is carried out', async () => {
    const { adds, services } = await inDoubt();
    services.add(typed());
    await adds.give(1, ok(ADDED));

    const adding = services.add(typed());
    await adds.give(2, BROKEN);

    expect(await adding).toEqual({ kind: 'trouble', trouble: BROKEN, isInDoubt: false });
  });

  test.each([
    { name: 'with the added service', list: [FIRST, ADDED] },
    { name: 'without it', list: [FIRST] },
  ])('is told by itself when the list came $name after the first', async ({ list }) => {
    const { adds, lists, services } = await ready();
    const first = services.add(typed());
    await adds.give(0, TIMEOUT);
    await lists.give(1, ok(list));
    expect(await first).toEqual({ kind: 'trouble', trouble: TIMEOUT, isInDoubt: true });

    const adding = services.add(typed({ name: 'Other' }));
    await adds.give(1, BROKEN);

    expect(await adding).toEqual({ kind: 'trouble', trouble: BROKEN, isInDoubt: false });
  });

  test('is told by itself when the list came only at a later reading', async () => {
    const { adds, lists, services } = await inDoubt();
    services.reread();
    await lists.give(2, ok([FIRST]));

    const adding = services.add(typed());
    await adds.give(1, NOT_SENT);

    expect(await adding).toEqual({ kind: 'trouble', trouble: NOT_SENT, isInDoubt: false });
  });
});

describe('an add beside a list that is read again', () => {
  // The services while the list is read again: the reading is the list door's second call.
  async function reading() {
    const all = await ready();
    all.services.reread();
    expect(all.lists.count).toBe(2);
    return all;
  }

  test('an older list does not take the new card off: it is read once more', async () => {
    const { adds, lists, services } = await reading();

    services.add(typed());
    await adds.give(0, ok(ADDED));
    await lists.give(1, ok([FIRST]));

    expect(services.list).toEqual({ step: 'ready', services: [FIRST, ADDED] });
    expect(lists.count).toBe(3);
    await lists.give(2, ok([FIRST, ADDED]));
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, ADDED] });
    expect(lists.count).toBe(3);
  });

  test('a list that already holds the new service does not double it', async () => {
    const { adds, lists, services } = await reading();

    services.add(typed());
    await lists.give(1, ok([ADDED, FIRST]));
    expect(services.list).toEqual({ step: 'ready', services: [ADDED, FIRST] });
    await adds.give(0, ok(ADDED_WORKS));

    expect(services.list).toEqual({ step: 'ready', services: [ADDED_WORKS, FIRST] });
    expect(lists.count).toBe(2);
  });

  test('an add in doubt waits for a list that was asked for after it', async () => {
    const { adds, lists, services } = await reading();
    const adding = services.add(typed());
    const seen = watched(adding);
    await adds.give(0, TIMEOUT);

    await lists.give(1, ok([FIRST]));
    expect(seen.isSettled).toBe(false);
    expect(services.isAdding).toBe(true);
    expect(lists.count).toBe(3);
    await lists.give(2, ok([FIRST, ADDED]));

    expect(await adding).toEqual({ kind: 'trouble', trouble: TIMEOUT, isInDoubt: true });
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, ADDED] });
    expect(services.isAdding).toBe(false);
  });
});

describe('stop()', () => {
  test.each([
    { name: 'a saved service', answer: ok(ADDED), outcome: { kind: 'added' } },
    {
      name: 'a refusal',
      answer: REFUSED,
      outcome: { kind: 'trouble', trouble: REFUSED, isInDoubt: false },
    },
    {
      name: 'no answer',
      answer: TIMEOUT,
      outcome: { kind: 'trouble', trouble: TIMEOUT, isInDoubt: true },
    },
  ])('before the answer: $name changes and starts nothing', async ({ answer, outcome }) => {
    const { adds, checks, lists, services } = await ready();
    const adding = services.add(typed());

    services.stop();
    await adds.give(0, answer);

    expect(await adding).toEqual(outcome);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST] });
    expect(services.isAdding).toBe(true);
    expect(services.busy).toEqual({});
    expect(checks.count).toBe(0);
    expect(lists.count).toBe(1);
  });

  test.each([
    { name: 'a list', late: ok([FIRST, ADDED]) },
    { name: 'a failure', late: UNREACHABLE },
  ])('while the list is read after a lost add: $name changes nothing', async ({ late }) => {
    const { adds, lists, services } = await ready();
    const adding = services.add(typed());
    await adds.give(0, TIMEOUT);
    expect(lists.count).toBe(2);

    services.stop();
    expect(await adding).toEqual({ kind: 'trouble', trouble: TIMEOUT, isInDoubt: true });
    await lists.give(1, late);

    expect(services.list).toEqual({ step: 'ready', services: [FIRST] });
    expect(services.stale).toBeNull();
    expect(services.isAdding).toBe(true);
    expect(lists.count).toBe(2);
  });
});
