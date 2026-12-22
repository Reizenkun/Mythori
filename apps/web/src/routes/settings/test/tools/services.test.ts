import { describe, expect, test } from 'vitest';
import { createServices } from '../../tools/services.svelte.ts';
import { failed, ok } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { card } from '../fakes/service-cards.ts';

const TIMEOUT = failed({ kind: 'timeout' });

function fresh() {
  const held = heldDoors();
  return { ...held, services: createServices(held.doors) };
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
