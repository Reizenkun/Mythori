import { describe, expect, test } from 'vitest';
import { createServices } from '../../tools/services.svelte.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const CHANGED = refused(409, 'service.changed');
const NOT_FOUND = refused(404, 'service.not_found');

const FIRST = card({ id: FIRST_ID, name: 'First' });
const SECOND = card({ id: SECOND_ID, name: 'Second' });
const FIRST_WORKS = card({ id: FIRST_ID, name: 'First', status: 'ok' });
const NOT_CHECKED = { kind: 'trouble', action: 'check', trouble: TIMEOUT };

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
    expect(services.isGone).toBe(false);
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

  test('a service that is no longer there goes at once, and the list is read again', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);

    await checks.give(0, NOT_FOUND);

    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.isGone).toBe(true);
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
      [FIRST_ID]: { kind: 'trouble', action: 'check', trouble: answer },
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

  test('a new check drops the word of a service that is gone', async () => {
    const { checks, services } = await ready();
    services.check(FIRST_ID);
    await checks.give(0, NOT_FOUND);
    expect(services.isGone).toBe(true);

    services.check(SECOND_ID);

    expect(services.isGone).toBe(false);
  });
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
    expect(services.busy).toEqual({});
    expect(lists.count).toBe(2);
  });

  test('that fails leaves the cards, and the next one is asked for as before', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    await checks.give(0, TIMEOUT);

    await lists.give(1, TIMEOUT);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    services.check(FIRST_ID);
    await checks.give(1, TIMEOUT);

    expect(lists.count).toBe(3);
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
    expect(services.isGone).toBe(false);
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

  test('the answer of the only reading that comes after it is dropped', async () => {
    const { checks, lists, services } = await ready();
    services.check(FIRST_ID);
    await checks.give(0, TIMEOUT);

    services.stop();
    await lists.give(1, ok([]));

    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
  });

  test('no check starts after it', async () => {
    const { checks, services } = await ready();

    services.stop();
    services.check(FIRST_ID);

    expect(checks.count).toBe(0);
    expect(services.busy).toEqual({});
  });
});
