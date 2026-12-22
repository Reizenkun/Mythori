import { describe, expect, test } from 'vitest';
import { noteTitle } from '../../tools/service-text.ts';
import { createServices } from '../../tools/services.svelte.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { settle } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';
import { watched } from '../fakes/watched.ts';

const DELETED = ok<unknown>({ ok: true });
const TIMEOUT = failed({ kind: 'timeout' });
const NOT_FOUND = refused(404, 'service.not_found');
const BROKEN = refused(500, 'server.unexpected');
const NOT_SENT = failed({ kind: 'no_backend', failure: { code: 'stopped', detail: '' } });
const IN_USE = refused(409, 'service.in_use', { fields: ['strong', 'extraction_agent'] });

const FIRST = card({ id: FIRST_ID, name: 'First' });
const SECOND = card({ id: SECOND_ID, name: 'Second' });

// The services with two cards on the page, and no reading out.
async function ready() {
  const held = heldDoors();
  const services = createServices(held.doors);
  services.load();
  await held.lists.give(0, ok([FIRST, SECOND]));
  return { ...held, services };
}

// The same services with the delete of the first one out.
async function deleting() {
  const all = await ready();
  const removing = watched(all.services.remove(FIRST_ID));
  return { ...all, removing };
}

describe('a deleted service', () => {
  test.each([
    { name: 'by this delete', answer: DELETED, isEnded: true, asked: 1 },
    { name: 'by someone else before it', answer: NOT_FOUND, isEnded: false, asked: 2 },
  ])('$name leaves the list by its name', async ({ answer, isEnded, asked }) => {
    const { lists, removedIds, removes, removing, services } = await deleting();
    expect(services.busy).toEqual({ [FIRST_ID]: 'remove' });
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });

    await removes.give(0, answer);

    expect(removedIds).toEqual([FIRST_ID]);
    expect(removing.isSettled).toBe(isEnded);
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.gone).toEqual(['First']);
    expect(services.notes).toEqual({});
    expect(services.busy).toEqual({});
    expect(lists.count).toBe(asked);
  });

  test('by someone else before it ends with a new reading, which shows what else changed', async () => {
    const third = card({ id: '5b7d2c90-1e3a-4f46-9c08-7a6e4d1b3f33', name: 'Third' });
    const { lists, removes, removing, services } = await deleting();
    await removes.give(0, NOT_FOUND);
    expect(removing.isSettled).toBe(false);

    await lists.give(1, ok([SECOND, third]));

    expect(removing.isSettled).toBe(true);
    expect(services.list).toEqual({ step: 'ready', services: [SECOND, third] });
    expect(services.gone).toEqual(['First']);
    expect(lists.count).toBe(2);
  });

  test('has a list that may be old read again, and does not wait for it', async () => {
    const { lists, removes, removing, services } = await deleting();
    services.reread();
    await lists.give(1, TIMEOUT);
    expect(services.stale).toEqual(TIMEOUT);

    await removes.give(0, DELETED);
    expect(removing.isSettled).toBe(true);
    expect(lists.count).toBe(3);
    await lists.give(2, ok([SECOND]));

    expect(services.stale).toBeNull();
    expect(services.gone).toEqual(['First']);
  });

  test('is not brought back by a list that is older than its delete', async () => {
    const { lists, removes, services } = await deleting();
    services.reread();
    await removes.give(0, DELETED);
    expect(lists.count).toBe(2);

    await lists.give(1, ok([FIRST, SECOND]));
    expect(lists.count).toBe(3);
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    await lists.give(2, ok([SECOND]));

    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.gone).toEqual(['First']);
  });

  test('is told by the name it had at the press', async () => {
    const { lists, removes, services } = await deleting();
    services.reread();
    await lists.give(1, ok([{ ...FIRST, name: 'Renamed' }, SECOND]));

    await removes.give(0, DELETED);

    expect(services.gone).toEqual(['First']);
  });
});

describe('a delete that starts', () => {
  test('drops the note of its own card and the names of the gone', async () => {
    const { removes, services } = await deleting();
    await removes.give(0, IN_USE);
    services.remove(SECOND_ID);
    await removes.give(1, NOT_FOUND);
    expect(Object.keys(services.notes)).toEqual([FIRST_ID]);
    expect(services.gone).toEqual(['Second']);

    services.remove(FIRST_ID);

    expect(services.notes).toEqual({});
    expect(services.gone).toEqual([]);
  });

  test('finds no card that is busy, and lets no other action start on its own', async () => {
    const { checks, keys, removes, services } = await deleting();
    services.check(SECOND_ID);

    services.remove(SECOND_ID);
    services.remove(FIRST_ID);
    services.check(FIRST_ID);
    expect(await services.replaceKey(FIRST_ID, 'a-key')).toBe('busy');

    expect(removes.count).toBe(1);
    expect(checks.count).toBe(1);
    expect(keys.count).toBe(0);
    expect(services.busy).toEqual({ [FIRST_ID]: 'remove', [SECOND_ID]: 'check' });
  });
});

describe('a delete that is refused', () => {
  test('because of the model fields names them, and the card stays', async () => {
    const { lists, removes, removing, services } = await deleting();

    await removes.give(0, IN_USE);

    expect(removing.isSettled).toBe(true);
    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'in_use', fields: ['strong', 'extraction_agent'] },
    });
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.gone).toEqual([]);
    expect(services.busy).toEqual({});
    expect(lists.count).toBe(1);
  });

  test.each([
    { name: 'a conflict of another kind', answer: refused(409, 'service.changed') },
    { name: 'the code of use under another status', answer: refused(422, 'service.in_use') },
    { name: 'an error of the backend', answer: refused(500, 'server.unexpected') },
  ])('by $name is a trouble, and nothing is read', async ({ answer }) => {
    const { lists, removes, services } = await deleting();

    await removes.give(0, answer);

    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'trouble', action: 'remove', trouble: answer, isInDoubt: false },
    });
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.gone).toEqual([]);
    expect(lists.count).toBe(1);
  });
});

describe('a delete without an answer', () => {
  const NOTED = {
    [FIRST_ID]: { kind: 'trouble', action: 'remove', trouble: TIMEOUT, isInDoubt: true },
  };

  test('ends when the list was read again, and keeps its note while the service is there', async () => {
    const { lists, removes, removing, services } = await deleting();
    await removes.give(0, TIMEOUT);
    expect(services.notes).toEqual(NOTED);
    expect(services.busy).toEqual({});
    expect(lists.count).toBe(2);
    expect(removing.isSettled).toBe(false);

    await lists.give(1, ok([FIRST, SECOND]));

    expect(removing.isSettled).toBe(true);
    expect(services.notes).toEqual(NOTED);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.gone).toEqual([]);
  });

  test('that went through is told when the list no longer has the service', async () => {
    const { lists, removes, removing, services } = await deleting();
    await removes.give(0, TIMEOUT);
    expect(services.gone).toEqual([]);

    await lists.give(1, ok([SECOND]));

    expect(removing.isSettled).toBe(true);
    expect(services.list).toEqual({ step: 'ready', services: [SECOND] });
    expect(services.gone).toEqual(['First']);
  });

  test('keeps the card and its note when the list cannot be read either', async () => {
    const { lists, removes, removing, services } = await deleting();
    await removes.give(0, TIMEOUT);

    await lists.give(1, TIMEOUT);

    expect(removing.isSettled).toBe(true);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.notes).toEqual(NOTED);
    expect(services.gone).toEqual([]);
    expect(services.stale).toEqual(TIMEOUT);
  });

  test.each([
    { name: 'refused', answer: BROKEN },
    { name: 'never sent', answer: NOT_SENT },
  ])('stays in doubt when a second delete is $name', async ({ answer }) => {
    const { lists, removes, services } = await deleting();
    await removes.give(0, TIMEOUT);
    await lists.give(1, ok([FIRST, SECOND]));

    services.remove(FIRST_ID);
    await removes.give(1, answer);

    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'trouble', action: 'remove', trouble: answer, isInDoubt: true },
    });
    expect(Object.values(services.notes).map(noteTitle)).toEqual([
      'The service may not have been deleted. See the list',
    ]);
    expect(lists.count).toBe(2);
  });

  test('was not carried out when a second delete finds the service in use', async () => {
    const { lists, removes, services } = await deleting();
    await removes.give(0, TIMEOUT);
    await lists.give(1, ok([FIRST, SECOND]));

    services.remove(FIRST_ID);
    await removes.give(1, IN_USE);

    expect(services.notes).toEqual({
      [FIRST_ID]: { kind: 'in_use', fields: ['strong', 'extraction_agent'] },
    });
  });

  test('that went through is told by the first good reading, however late, and once', async () => {
    const { lists, removes, services } = await deleting();
    await removes.give(0, TIMEOUT);
    await lists.give(1, TIMEOUT);
    expect(services.gone).toEqual([]);

    services.reread();
    await lists.give(2, ok([SECOND]));
    expect(services.gone).toEqual(['First']);
    services.reread();
    await lists.give(3, ok([SECOND]));

    expect(services.gone).toEqual(['First']);
  });

  test.each(['remove', 'check'] as const)(
    'that went through is told once when a new %s finds the service gone before the list does',
    async (action) => {
      const { checks, lists, removes, removing, services } = await deleting();
      await removes.give(0, TIMEOUT);
      services[action](FIRST_ID);
      await (action === 'remove' ? removes.give(1, NOT_FOUND) : checks.give(0, NOT_FOUND));
      expect(services.gone).toEqual(['First']);

      await lists.give(1, ok([SECOND]));
      await lists.give(2, ok([SECOND]));

      expect(removing.isSettled).toBe(true);
      expect(services.gone).toEqual(['First']);
    },
  );
});

describe('stop()', () => {
  test.each([
    { name: 'a good answer', answer: DELETED },
    { name: 'a service that is not there', answer: NOT_FOUND },
    { name: 'a refusal', answer: IN_USE },
    { name: 'no answer', answer: TIMEOUT },
  ])('before the end: $name changes nothing, and nothing is read', async ({ answer }) => {
    const { lists, removes, removing, services } = await deleting();

    services.stop();
    await removes.give(0, answer);

    expect(removing.isSettled).toBe(true);
    expect(services.list).toEqual({ step: 'ready', services: [FIRST, SECOND] });
    expect(services.busy).toEqual({ [FIRST_ID]: 'remove' });
    expect(services.notes).toEqual({});
    expect(services.gone).toEqual([]);
    expect(lists.count).toBe(1);
  });

  test('while the list is read after a lost delete: no name is added', async () => {
    const { lists, removes, removing, services } = await deleting();
    services.reread();
    await lists.give(1, ok([SECOND]));
    expect(services.gone).toEqual(['First']);
    await removes.give(0, TIMEOUT);
    expect(lists.count).toBe(3);

    services.stop();
    await settle();
    expect(removing.isSettled).toBe(true);
    await lists.give(2, ok([]));

    expect(services.gone).toEqual(['First']);
  });

  test('no delete starts after it', async () => {
    const { removes, services } = await ready();

    services.stop();
    await services.remove(FIRST_ID);

    expect(removes.count).toBe(0);
    expect(services.busy).toEqual({});
  });
});
