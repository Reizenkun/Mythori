import { describe, expect, test } from 'vitest';
import type { Trouble } from '../../../../lib/types/trouble.ts';
import { noteTitle } from '../../tools/service-text.ts';
import { createServices } from '../../tools/services.svelte.ts';
import type { ServiceCard, Services } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { settle } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';
import { watched } from '../fakes/watched.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const REFUSED = refused(422, 'request.invalid');
const NOT_FOUND = refused(404, 'service.not_found');
const BROKEN = refused(500, 'server.unexpected');
const NOT_SENT = failed({ kind: 'no_backend', failure: { code: 'stopped', detail: '' } });

const ADDRESS = 'https://models.example/v1';
const FIRST = card({ id: FIRST_ID, name: 'First', status: 'error', statusDetail: 'key_rejected' });
const SECOND = card({ id: SECOND_ID, name: 'Second', kind: 'openai-compatible', baseUrl: ADDRESS });
const FIRST_SAVED = card({ id: FIRST_ID, name: 'First' });
const FIRST_WORKS = card({ id: FIRST_ID, name: 'First', status: 'ok' });

function fresh() {
  const held = heldDoors();
  return { ...held, services: createServices(held.doors) };
}

// The services with these cards on the page, and no reading out.
async function ready(cards: ServiceCard[] = [FIRST, SECOND]) {
  const all = fresh();
  all.services.load();
  await all.lists.give(0, ok(cards));
  return all;
}

describe('a new key', () => {
  test('goes to its service with the address the page has', async () => {
    const { sentKeys, services } = await ready();

    services.replaceKey(FIRST_ID, ' first-key ');
    services.replaceKey(SECOND_ID, 'second-key');

    expect(sentKeys).toEqual([
      { id: FIRST_ID, update: { apiKey: 'first-key', baseUrl: null } },
      { id: SECOND_ID, update: { apiKey: 'second-key', baseUrl: ADDRESS } },
    ]);
    expect(services.busy).toEqual({ [FIRST_ID]: 'key', [SECOND_ID]: 'key' });
  });

  test('that is saved ends while its check is still out', async () => {
    const { checks, checkedIds, keys, lists, services } = await ready();

    const saving = watched(services.replaceKey(FIRST_ID, 'a-key'));
    await keys.give(0, ok(FIRST_SAVED));

    expect(saving.isSettled).toBe(true);
    expect(services.busy).toEqual({ [FIRST_ID]: 'check' });
    expect(services.list).toEqual({ step: 'ready', services: [FIRST_SAVED, SECOND] });
    expect(checkedIds).toEqual([FIRST_ID]);
    await checks.give(0, ok(FIRST_WORKS));

    expect(services.busy).toEqual({});
    expect(services.list).toEqual({ step: 'ready', services: [FIRST_WORKS, SECOND] });
    expect(services.notes).toEqual({});
    expect(lists.count).toBe(1);
  });

  test('that is saved is told as saved', async () => {
    const { keys, services } = await ready();

    const saving = services.replaceKey(FIRST_ID, 'a-key');
    await keys.give(0, ok(FIRST_SAVED));

    expect(await saving).toBe('saved');
  });

  test('drops the note of its own card and the names of the gone', async () => {
    const third = card({ id: '5b7d2c90-1e3a-4f46-9c08-7a6e4d1b3f33', name: 'Third' });
    const { checks, services } = await ready([FIRST, SECOND, third]);
    services.check(FIRST_ID);
    services.check(SECOND_ID);
    services.check(third.id);
    await checks.give(0, refused(500, 'server.unexpected'));
    await checks.give(1, refused(500, 'server.unexpected'));
    await checks.give(2, NOT_FOUND);
    expect(services.gone).toEqual(['Third']);

    services.replaceKey(FIRST_ID, 'a-key');

    expect(Object.keys(services.notes)).toEqual([SECOND_ID]);
    expect(services.gone).toEqual([]);
  });
});

describe('the check that starts by itself after a saved key', () => {
  test('keeps the name of a service that a reading took off meanwhile', async () => {
    const { checks, checkedIds, keys, lists, services } = await ready();
    services.replaceKey(FIRST_ID, 'a-key');
    services.reread();
    await lists.give(1, ok([FIRST]));
    expect(services.gone).toEqual(['Second']);

    await keys.give(0, ok(FIRST_SAVED));
    expect(checkedIds).toEqual([FIRST_ID]);
    expect(services.gone).toEqual(['Second']);
    await checks.give(0, ok(FIRST_WORKS));

    expect(services.gone).toEqual(['Second']);
  });

  test('keeps the name of a service that was deleted meanwhile', async () => {
    const { checks, keys, removes, services } = await ready();
    services.remove(FIRST_ID);
    services.replaceKey(SECOND_ID, 'a-key');
    await removes.give(0, ok({ ok: true }));
    expect(services.gone).toEqual(['First']);

    await keys.give(0, ok(SECOND));

    expect(checks.count).toBe(1);
    expect(services.gone).toEqual(['First']);
  });
});

describe('nothing is sent', () => {
  test.each([
    { name: 'a blank key', key: '  ', baseUrl: null, fault: 'key_missing' },
    { name: 'a stored address of no use', key: 'a-key', baseUrl: 'ftp://x', fault: 'other' },
  ])('for $name, and the card is not marked', async ({ key, baseUrl, fault }) => {
    const { keys, lists, services } = await ready([{ ...FIRST, baseUrl }]);

    expect(await services.replaceKey(FIRST_ID, key)).toBe(fault);

    expect(keys.count).toBe(0);
    expect(lists.count).toBe(1);
    expect(services.busy).toEqual({});
    expect(services.notes).toEqual({});
  });

  test('while the card is checked, or saves another key', async () => {
    const { keys, services } = await ready();
    services.check(FIRST_ID);
    services.replaceKey(SECOND_ID, 'a-key');

    expect(await services.replaceKey(FIRST_ID, 'a-key')).toBe('busy');
    expect(await services.replaceKey(SECOND_ID, 'another-key')).toBe('busy');

    expect(keys.count).toBe(1);
    expect(services.busy).toEqual({ [FIRST_ID]: 'check', [SECOND_ID]: 'key' });
  });

  test('before the list is there, for a service that is not in it, and after stop()', async () => {
    const { keys, lists, services } = fresh();
    services.load();
    expect(await services.replaceKey(FIRST_ID, 'a-key')).toBe('busy');
    await lists.give(0, ok([FIRST]));
    expect(await services.replaceKey(SECOND_ID, 'a-key')).toBe('busy');

    services.stop();
    expect(await services.replaceKey(FIRST_ID, 'a-key')).toBe('busy');

    expect(keys.count).toBe(0);
    expect(services.busy).toEqual({});
  });
});

describe('a key that is not saved', () => {
  test('by a refusal is noted, and nothing is read or checked', async () => {
    const { checks, keys, lists, services } = await ready();

    const saving = services.replaceKey(FIRST_ID, 'a-key');
    await keys.give(0, REFUSED);

    expect(await saving).toBe('failed');
    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'trouble', action: 'key', trouble: REFUSED, isInDoubt: false },
    });
    expect(services.busy).toEqual({});
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(lists.count).toBe(1);
    expect(checks.count).toBe(0);
  });

  test('because the service is gone takes its card off by its name', async () => {
    const { keys, lists, services } = await ready();

    const saving = services.replaceKey(FIRST_ID, 'a-key');
    const seen = watched(saving);
    await keys.give(0, NOT_FOUND);
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.gone).toEqual(['First']);
    expect(services.notes).toEqual({});
    expect(services.busy).toEqual({});
    expect(lists.count).toBe(2);
    expect(seen.isSettled).toBe(false);
    await lists.give(1, ok([SECOND]));

    expect(await saving).toBe('failed');
    expect(services.gone).toEqual(['First']);
  });

  test('for want of an answer ends when the list was read again', async () => {
    const { checks, keys, lists, services } = await ready();

    const saving = services.replaceKey(FIRST_ID, 'a-key');
    const seen = watched(saving);
    await keys.give(0, TIMEOUT);
    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'trouble', action: 'key', trouble: TIMEOUT, isInDoubt: true },
    });
    expect(services.busy).toEqual({});
    expect(lists.count).toBe(2);
    expect(seen.isSettled).toBe(false);
    await lists.give(1, ok([FIRST_SAVED, SECOND]));

    expect(await saving).toBe('failed');
    expect(services.list).toEqual({ step: 'ready', services: [FIRST_SAVED, SECOND] });
    expect(Object.keys(services.notes)).toEqual([FIRST_ID]);
    expect(Object.values(services.notes).map(noteTitle)).toEqual([
      'The key may not have been saved. Save it again',
    ]);
    expect(services.gone).toEqual([]);
    expect(checks.count).toBe(0);
  });

  test('for want of an answer names the service when the list no longer has it', async () => {
    const { keys, lists, services } = await ready();

    const saving = services.replaceKey(FIRST_ID, 'a-key');
    await keys.give(0, TIMEOUT);
    expect(services.gone).toEqual([]);
    await lists.give(1, ok([SECOND]));

    expect(await saving).toBe('failed');
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.gone).toEqual(['First']);
  });
});

describe('a key after one that was not saved', () => {
  // The first service with its key sent and this answer to it, and no reading out.
  async function sentOnce(answer: Trouble) {
    const all = await ready();
    all.services.replaceKey(FIRST_ID, 'a-key');
    await all.keys.give(0, answer);
    if (answer.status === 'failed') {
      await all.lists.give(1, ok([FIRST, SECOND]));
    }
    return all;
  }

  function titles(services: Services): string[] {
    return Object.values(services.notes).map(noteTitle);
  }

  test.each([
    { name: 'is refused', answer: BROKEN },
    { name: 'is never sent', answer: NOT_SENT },
  ])('for want of an answer leaves the doubt when it $name', async ({ answer }) => {
    const { keys, lists, services } = await sentOnce(TIMEOUT);

    const saving = services.replaceKey(FIRST_ID, 'a-key');
    await keys.give(1, answer);

    expect(await saving).toBe('failed');
    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'trouble', action: 'key', trouble: answer, isInDoubt: true },
    });
    expect(titles(services)).toEqual(['The key may not have been saved. Save it again']);
    expect(lists.count).toBe(2);
  });

  test('by a refusal is told as not saved when it is refused too', async () => {
    const { keys, services } = await sentOnce(REFUSED);

    services.replaceKey(FIRST_ID, 'a-key');
    await keys.give(1, BROKEN);

    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'trouble', action: 'key', trouble: BROKEN, isInDoubt: false },
    });
    expect(titles(services)).toEqual(['The key was not saved']);
  });

  test('for want of an answer leaves no doubt to a delete that is refused', async () => {
    const { removes, services } = await sentOnce(TIMEOUT);

    services.remove(FIRST_ID);
    await removes.give(0, BROKEN);

    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'trouble', action: 'remove', trouble: BROKEN, isInDoubt: false },
    });
  });
});

describe('a key beside a list that is read again', () => {
  test('an older list does not take the place of the saved card: it is read once more', async () => {
    const { checks, keys, lists, services } = await ready();
    services.replaceKey(FIRST_ID, 'a-key');
    services.reread();
    await keys.give(0, ok(FIRST_SAVED));
    expect(lists.count).toBe(2);

    await lists.give(1, ok([FIRST, SECOND]));

    expect(lists.count).toBe(3);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST_SAVED, SECOND] });
    expect(checks.count).toBe(1);
  });

  test('a card that a reading took off meanwhile stays off, and is not checked', async () => {
    const { checks, keys, lists, services } = await ready();
    const saving = services.replaceKey(FIRST_ID, 'a-key');
    services.reread();
    await lists.give(1, ok([SECOND]));

    await keys.give(0, ok(FIRST_SAVED));

    expect(await saving).toBe('saved');
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.busy).toEqual({});
    expect(checks.count).toBe(0);
  });

  test('a service that is gone has the name it had at the press', async () => {
    const { keys, lists, services } = await ready();
    services.replaceKey(FIRST_ID, 'a-key');
    services.reread();
    await lists.give(1, ok([{ ...FIRST, name: 'Renamed' }, SECOND]));

    await keys.give(0, NOT_FOUND);

    expect(services.gone).toEqual(['First']);
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
  });
});

describe('a saved key beside a list that may be old', () => {
  // The services after a reading of the list that failed, and no reading out.
  async function withOldList() {
    const all = await ready();
    all.services.reread();
    await all.lists.give(1, TIMEOUT);
    return all;
  }

  test.each([
    { name: 'is refused', answer: BROKEN },
    { name: 'is never sent', answer: NOT_SENT },
  ])('has it read again, also when the check of the key $name', async ({ answer }) => {
    const { checks, keys, lists, services } = await withOldList();
    services.replaceKey(FIRST_ID, 'a-key');
    await keys.give(0, ok(FIRST_SAVED));

    await checks.give(0, answer);
    expect(services.stale).toEqual(TIMEOUT);
    expect(lists.count).toBe(3);
    await lists.give(2, ok([FIRST_SAVED, SECOND]));

    expect(services.stale).toBeNull();
    expect(lists.count).toBe(3);
  });

  test('has no second reading started by a check that passes beside the first', async () => {
    const { checks, keys, lists, services } = await withOldList();
    services.replaceKey(FIRST_ID, 'a-key');
    await keys.give(0, ok(FIRST_SAVED));
    expect(lists.count).toBe(3);

    await checks.give(0, ok(FIRST_WORKS));
    expect(lists.count).toBe(3);
    // The checked card is newer than that reading, so the reading is sent once more when it ends.
    await lists.give(2, ok([FIRST_SAVED, SECOND]));
    expect(services.list).toEqual({ step: 'ready', services: [FIRST_WORKS, SECOND] });
    expect(lists.count).toBe(4);
    await lists.give(3, ok([FIRST_WORKS, SECOND]));

    expect(services.stale).toBeNull();
    expect(lists.count).toBe(4);
  });
});

describe('stop()', () => {
  test.each([
    { name: 'a saved key', answer: ok(FIRST_SAVED), outcome: 'saved' },
    { name: 'a refusal', answer: REFUSED, outcome: 'failed' },
    { name: 'a service that is not there', answer: NOT_FOUND, outcome: 'failed' },
    { name: 'no answer', answer: TIMEOUT, outcome: 'failed' },
  ])('before the answer: $name changes and starts nothing', async ({ answer, outcome }) => {
    const { checks, keys, lists, services } = await ready();
    const saving = services.replaceKey(FIRST_ID, 'a-key');

    services.stop();
    await keys.give(0, answer);

    expect(await saving).toBe(outcome);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.busy).toEqual({ [FIRST_ID]: 'key' });
    expect(services.notes).toEqual({});
    expect(services.gone).toEqual([]);
    expect(checks.count).toBe(0);
    expect(lists.count).toBe(1);
  });

  test('while the list is read after a lost save lets the save go, and drops the list', async () => {
    const { keys, lists, services } = await ready();
    const saving = watched(services.replaceKey(FIRST_ID, 'a-key'));
    await keys.give(0, TIMEOUT);

    services.stop();
    await settle();
    expect(saving.isSettled).toBe(true);
    await lists.give(1, ok([]));

    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
  });
});
