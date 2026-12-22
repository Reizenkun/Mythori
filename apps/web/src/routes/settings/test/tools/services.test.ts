import { describe, expect, test } from 'vitest';
import { noteTitle } from '../../tools/service-text.ts';
import { createServices } from '../../tools/services.svelte.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { settle } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';
import { watched } from '../fakes/watched.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const REFUSED = refused(500, 'server.unexpected');
const CHANGED = refused(409, 'service.changed');
const NOT_FOUND = refused(404, 'service.not_found');
const NOT_SENT = failed({ kind: 'no_backend', failure: { code: 'stopped', detail: '' } });

const THIRD_ID = '5b7d2c90-1e3a-4f46-9c08-7a6e4d1b3f33';

const FIRST = card({ id: FIRST_ID, name: 'First' });
const SECOND = card({ id: SECOND_ID, name: 'Second' });
const THIRD = card({ id: THIRD_ID, name: 'Third' });
const FIRST_WORKS = card({ id: FIRST_ID, name: 'First', status: 'ok' });
const NOT_CHECKED = { kind: 'trouble', action: 'check', trouble: TIMEOUT, isInDoubt: true };

function fresh() {
  const held = heldDoors();
  return { ...held, services: createServices(held.doors) };
}

// The services with these cards on the page, and no reading out.
async function ready(cards = [FIRST, SECOND]) {
  const all = fresh();
  all.services.load();
  await all.lists.give(0, ok(cards));
  return all;
}

describe('load()', () => {
  test('a list that comes is ready', async () => {
    const { lists, services } = fresh();
    expect(services.list).toEqual({ step: 'loading' });
    expect(lists.count).toBe(0);

    services.load();
    expect(services.list).toEqual({ step: 'loading' });
    await lists.give(0, ok([card()]));

    expect(services.list).toEqual({ step: 'ready', services: [card()] });
    expect(services.gone).toEqual([]);
    expect(services.stale).toBeNull();
    expect(services.isReading).toBe(false);
  });

  test('a list that did not come is failed, and the next load asks again', async () => {
    const { lists, services } = fresh();
    services.load();
    await lists.give(0, TIMEOUT);
    expect(services.list).toEqual({ step: 'failed', trouble: TIMEOUT });

    services.load();
    expect(services.list).toEqual({ step: 'loading' });
    await lists.give(1, ok([]));

    expect(services.list).toEqual({ step: 'ready', services: [] });
  });

  test('two loads at once ask once', async () => {
    const { lists, services } = fresh();
    services.load();
    services.load();
    expect(lists.count).toBe(1);

    await lists.give(0, TIMEOUT);
    services.load();
    services.load();

    expect(lists.count).toBe(2);
  });

  test('a list that is ready is not asked for again', async () => {
    const { lists, services } = fresh();
    services.load();
    await lists.give(0, ok([card()]));

    services.load();

    expect(lists.count).toBe(1);
    expect(services.list).toEqual({ step: 'ready', services: [card()] });
  });
});

describe('stop()', () => {
  test.each([
    { name: 'a list', answer: ok([card()]) },
    { name: 'a failure', answer: TIMEOUT },
  ])('$name that comes after it changes nothing', async ({ answer }) => {
    const { lists, services } = fresh();
    services.load();

    services.stop();
    await lists.give(0, answer);

    expect(services.list).toEqual({ step: 'loading' });
  });

  test('nothing is asked after it', async () => {
    const { lists, services } = fresh();
    services.load();
    await lists.give(0, TIMEOUT);

    services.stop();
    services.load();

    expect(lists.count).toBe(1);
    expect(services.list).toEqual({ step: 'failed', trouble: TIMEOUT });
  });
});

describe('check()', () => {
  test('puts the checked service in the place of its card', async () => {
    const { checks, checkedIds, lists, services } = await ready();

    services.check(FIRST_ID);
    expect(services.busy).toEqual({ [FIRST_ID]: 'check' });
    await checks.give(0, ok(FIRST_WORKS));

    expect(checkedIds).toEqual([FIRST_ID]);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST_WORKS, SECOND] });
    expect(services.busy).toEqual({});
    expect(services.notes).toEqual({});
    expect(lists.count).toBe(1);
  });

  test('two services are checked each on its own', async () => {
    const { checks, checkedIds, services } = await ready();
    services.check(FIRST_ID);
    services.check(SECOND_ID);
    expect(checkedIds).toEqual([FIRST_ID, SECOND_ID]);
    expect(services.busy).toEqual({ [FIRST_ID]: 'check', [SECOND_ID]: 'check' });

    await checks.give(1, ok(card({ ...SECOND, status: 'ok' })));

    expect(services.busy).toEqual({ [FIRST_ID]: 'check' });
  });

  test('a service that is being checked is not asked again', async () => {
    const { checks, services } = await ready();
    services.check(FIRST_ID);
    services.check(FIRST_ID);
    expect(checks.count).toBe(1);

    await checks.give(0, ok(FIRST_WORKS));
    services.check(FIRST_ID);

    expect(checks.count).toBe(2);
  });

  test('nothing is asked before the list is there, and of a service that is not in it', async () => {
    const { checks, lists, services } = fresh();
    services.load();
    services.check(FIRST_ID);
    await lists.give(0, ok([FIRST]));

    services.check(SECOND_ID);

    expect(checks.count).toBe(0);
    expect(services.busy).toEqual({});
  });

  test.each([
    { name: 'a service changed meanwhile', answer: CHANGED, note: { kind: 'changed' } },
    { name: 'no answer', answer: TIMEOUT, note: NOT_CHECKED },
  ])('$name is noted, and the list is read again', async ({ answer, note }) => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);

    await checks.give(0, answer);
    expect(services.notes).toEqual({ [FIRST_ID]: note });
    expect(services.busy).toEqual({});
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(lists.count).toBe(2);
    await lists.give(1, ok([FIRST_WORKS]));

    expect(services.list).toEqual({ step: 'ready', services: [FIRST_WORKS] });
    expect(services.notes).toEqual({ [FIRST_ID]: note });
    expect(lists.count).toBe(2);
  });

  test('a service that is no longer there goes at once by its name, and the list is read again', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);

    await checks.give(0, NOT_FOUND);

    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.gone).toEqual(['First']);
    expect(services.notes).toEqual({});
    expect(services.busy).toEqual({});
    expect(lists.count).toBe(2);
  });

  test.each([
    { name: 'an error of the backend', answer: refused(500, 'server.unexpected') },
    { name: 'a conflict of another kind', answer: refused(409, 'service.in_use') },
    { name: 'the code of a change under another status', answer: refused(422, 'service.changed') },
  ])('$name is noted, and nothing is read', async ({ answer }) => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);

    await checks.give(0, answer);

    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'trouble', action: 'check', trouble: answer, isInDoubt: false },
    });
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(lists.count).toBe(1);
  });

  test('a new check drops the note of its own card alone', async () => {
    const { checks, services } = await ready();
    services.check(FIRST_ID);
    services.check(SECOND_ID);
    await checks.give(0, TIMEOUT);
    await checks.give(1, TIMEOUT);

    services.check(FIRST_ID);

    expect(services.notes).toEqual({ [SECOND_ID]: NOT_CHECKED });
  });

  test('services that are gone are named in the order of their answers', async () => {
    const { checks, services } = await ready();
    services.check(FIRST_ID);
    services.check(SECOND_ID);

    await checks.give(1, NOT_FOUND);
    await checks.give(0, NOT_FOUND);

    expect(services.gone).toEqual(['Second', 'First']);
    expect(services.list).toEqual({ step: 'ready', services: [] });
  });

  test('a check that starts drops the names of the gone, and one that does not start keeps them', async () => {
    const { checks, services } = await ready([FIRST, SECOND, THIRD]);
    services.check(FIRST_ID);
    services.check(SECOND_ID);
    await checks.give(0, NOT_FOUND);

    services.check(SECOND_ID);
    expect(services.gone).toEqual(['First']);
    services.check(THIRD_ID);

    expect(services.gone).toEqual([]);
  });

  test('a service that a reading takes off during its check is named by the reading, and once', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    services.reread();
    await lists.give(1, ok([SECOND]));
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.gone).toEqual(['First']);

    await checks.give(0, NOT_FOUND);
    expect(lists.count).toBe(3);
    await lists.give(2, ok([SECOND]));

    expect(services.gone).toEqual(['First']);
  });

  test('without an answer names the service when the list no longer has it', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    await checks.give(0, TIMEOUT);
    expect(services.gone).toEqual([]);

    await lists.give(1, ok([SECOND]));

    expect(services.gone).toEqual(['First']);
  });

  test('that ends well has a list that may be old read again', async () => {
    const { checks, lists, services } = await ready();
    services.reread();
    await lists.give(1, TIMEOUT);
    services.check(SECOND_ID);

    await checks.give(0, ok(SECOND));
    expect(lists.count).toBe(3);
    expect(services.stale).toEqual(TIMEOUT);
    await lists.give(2, ok([FIRST, SECOND]));

    expect(services.stale).toBeNull();
    expect(lists.count).toBe(3);
  });
});

test('a check, a key and a delete that were never sent are told as not done, and nothing is read', async () => {
  const { checks, keys, lists, removes, services } = await ready([FIRST, SECOND, THIRD]);
  services.check(FIRST_ID);
  services.replaceKey(SECOND_ID, 'a-key');
  services.remove(THIRD_ID);

  await checks.give(0, NOT_SENT);
  await keys.give(0, NOT_SENT);
  await removes.give(0, NOT_SENT);

  expect(Object.values(services.notes).map(noteTitle)).toEqual([
    'The service could not be checked',
    'The key was not saved',
    'The service was not deleted',
  ]);
  expect(services.stale).toBeNull();
  expect(lists.count).toBe(1);
});

describe('the list read again', () => {
  test('is dropped when a newer card came meanwhile, and is read once more', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    services.check(SECOND_ID);
    await checks.give(1, TIMEOUT);
    expect(lists.count).toBe(2);
    await checks.give(0, ok(FIRST_WORKS));

    await lists.give(1, ok([FIRST, SECOND]));
    expect(services.list).toEqual({ step: 'ready', services: [FIRST_WORKS, SECOND] });
    expect(lists.count).toBe(3);
    await lists.give(2, ok([FIRST_WORKS]));

    expect(services.list).toEqual({ step: 'ready', services: [FIRST_WORKS] });
    expect(lists.count).toBe(3);
  });

  test('is asked for one at a time: a second ask waits for the first', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    services.check(SECOND_ID);
    await checks.give(0, TIMEOUT);
    await checks.give(1, TIMEOUT);
    expect(lists.count).toBe(2);

    await lists.give(1, ok([]));
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(lists.count).toBe(3);
    await lists.give(2, ok([SECOND]));

    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(lists.count).toBe(3);
  });

  test('takes a card off for good: the answer of its check does not bring it back', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    services.check(SECOND_ID);
    await checks.give(1, TIMEOUT);
    await lists.give(1, ok([SECOND]));

    await checks.give(0, ok(FIRST_WORKS));

    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.gone).toEqual(['First']);
    expect(services.busy).toEqual({});
    expect(lists.count).toBe(2);
  });

  test('names each service it takes off, also two of one name', async () => {
    const { lists, services } = await ready([FIRST, { ...SECOND, name: 'First' }, THIRD]);
    services.reread();

    await lists.give(1, ok([THIRD]));

    expect(services.gone).toEqual(['First', 'First']);
  });

  test('names nothing when it only brings a card', async () => {
    const { lists, services } = await ready();
    services.reread();

    await lists.give(1, ok([THIRD, SECOND, FIRST]));

    expect(services.list).toEqual({ step: 'ready', services: [THIRD, SECOND, FIRST] });
    expect(services.gone).toEqual([]);
  });

  test('that was sent before a service was found gone does not put its card back', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    services.reread();
    await checks.give(0, NOT_FOUND);
    expect(lists.count).toBe(2);

    await lists.give(1, ok([FIRST, SECOND]));
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(lists.count).toBe(3);
    await lists.give(2, ok([SECOND]));

    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
  });

  test('that fails leaves the cards and says so, until the next good one', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    await checks.give(0, TIMEOUT);

    await lists.give(1, REFUSED);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.stale).toEqual(REFUSED);
    services.check(FIRST_ID);
    await checks.give(1, TIMEOUT);
    expect(services.stale).toEqual(REFUSED);
    expect(lists.count).toBe(3);
    await lists.give(2, ok([SECOND]));

    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.stale).toBeNull();
  });

  test('is told as under way through a dropped reading and the one after it', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    services.reread();
    expect(services.isReading).toBe(true);
    await checks.give(0, ok(FIRST_WORKS));

    await lists.give(1, ok([FIRST]));
    expect(services.isReading).toBe(true);
    await lists.give(2, ok([FIRST_WORKS]));

    expect(services.isReading).toBe(false);
  });

  test('that fails is no longer under way', async () => {
    const { lists, services } = await ready();
    services.reread();

    await lists.give(1, TIMEOUT);

    expect(services.isReading).toBe(false);
  });
});

describe('reread()', () => {
  test('ends with the answer of its reading, and asks for no second one meanwhile', async () => {
    const { lists, services } = await ready();
    const first = watched(services.reread());
    services.reread();
    await settle();
    expect(lists.count).toBe(2);
    expect(first.isSettled).toBe(false);

    await lists.give(1, ok([SECOND]));

    expect(first.isSettled).toBe(true);
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(lists.count).toBe(2);
  });

  test('ends too when the reading fails', async () => {
    const { lists, services } = await ready();
    const reading = watched(services.reread());

    await lists.give(1, TIMEOUT);

    expect(reading.isSettled).toBe(true);
    expect(services.stale).toEqual(TIMEOUT);
  });

  test('asks nothing before the list is ready, nor after stop()', async () => {
    const { lists, services } = fresh();
    services.reread();
    expect(lists.count).toBe(0);
    expect(services.isReading).toBe(false);
    services.load();
    await lists.give(0, ok([FIRST]));

    services.stop();
    services.reread();

    expect(lists.count).toBe(1);
    expect(services.isReading).toBe(false);
  });
});

describe('stop() and a check', () => {
  test.each([
    { name: 'a checked service', answer: ok(FIRST_WORKS) },
    { name: 'no answer', answer: TIMEOUT },
    { name: 'a service that is not there', answer: NOT_FOUND },
  ])('$name after it changes nothing, and nothing is read', async ({ answer }) => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);

    services.stop();
    await checks.give(0, answer);

    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.busy).toEqual({ [FIRST_ID]: 'check' });
    expect(services.notes).toEqual({});
    expect(services.gone).toEqual([]);
    expect(lists.count).toBe(1);
  });

  test('a list read again that comes after it is dropped, and is not read once more', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    services.check(SECOND_ID);
    await checks.give(0, TIMEOUT);
    await checks.give(1, TIMEOUT);

    services.stop();
    await lists.give(1, ok([]));

    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(lists.count).toBe(2);
  });

  test.each([
    { name: 'a list', answer: ok([]) },
    { name: 'a failure', answer: TIMEOUT },
  ])('$name that a reading brings after it is dropped, and nothing waits', async ({ answer }) => {
    const { lists, services } = await ready();
    const reading = watched(services.reread());

    services.stop();
    expect(services.isReading).toBe(false);
    await settle();
    expect(reading.isSettled).toBe(true);
    await lists.give(1, answer);

    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.stale).toBeNull();
    expect(services.isReading).toBe(false);
  });

  test('no check starts after it', async () => {
    const { checks, services } = await ready();

    services.stop();
    services.check(FIRST_ID);

    expect(checks.count).toBe(0);
    expect(services.busy).toEqual({});
  });
});
