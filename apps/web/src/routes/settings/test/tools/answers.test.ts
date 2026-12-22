import { describe, expect, test } from 'vitest';
import type { ApiFailure } from '../../../../lib/types/api.ts';
import { fieldsInUse, isOutcomeUnknown, serviceCard, serviceCards } from '../../tools/answers.ts';
import { failed, refused } from '../fakes/api-answers.ts';
import { backendService, card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

describe('serviceCard', () => {
  test('of the key only its presence is read', () => {
    const read = serviceCard.parse(backendService({ keyHint: 'wxyz' }));

    expect(read).toEqual(card({ hasKey: true }));
    expect('keyHint' in read).toBe(false);
    expect(JSON.stringify(read)).not.toContain('wxyz');
  });

  test.each([
    { name: 'a key too short to show', keyHint: '', hasKey: true },
    { name: 'no key', keyHint: null, hasKey: false },
  ])('$name', ({ keyHint, hasKey }) => {
    expect(serviceCard.parse(backendService({ keyHint })).hasKey).toBe(hasKey);
  });

  test('what the last check found and the address come through', () => {
    const found = {
      kind: 'openai-compatible',
      baseUrl: 'http://10.0.0.5:8080/v1',
      status: 'error',
      statusDetail: 'unreachable',
      isPlainHttpOutside: true,
    } as const;

    expect(serviceCard.parse(backendService(found))).toEqual(card(found));
  });

  test.each([
    { name: 'no word on the key', change: { keyHint: undefined } },
    { name: 'an unknown kind', change: { kind: 'telepathy' } },
    { name: 'an unknown status', change: { status: 'sleeping' } },
    { name: 'an unknown detail', change: { status: 'error', statusDetail: 'bored' } },
    { name: 'an id that is no uuid', change: { id: '17' } },
  ])('a card with $name is refused', ({ change }) => {
    const sent = { ...backendService(), ...change };

    expect(serviceCard.safeParse(sent).success).toBe(false);
    expect(serviceCards.safeParse([backendService(), sent]).success).toBe(false);
  });
});

test('serviceCards keeps the order of the backend', () => {
  const sent = [backendService({ id: SECOND_ID }), backendService({ id: FIRST_ID })];

  expect(serviceCards.parse(sent)).toEqual([card({ id: SECOND_ID }), card({ id: FIRST_ID })]);
});

describe('fieldsInUse', () => {
  function named(details: Record<string, unknown>) {
    return fieldsInUse({ httpStatus: 409, code: 'service.in_use', details });
  }

  test('gives the fields the refusal names, in its order', () => {
    expect(named({ fields: ['strong', 'junior'] })).toEqual(['strong', 'junior']);
  });

  test.each([
    { name: 'no fields', details: {} },
    { name: 'null', details: { fields: null } },
    { name: 'a string', details: { fields: 'strong' } },
    { name: 'a number', details: { fields: 2 } },
    { name: 'an object', details: { fields: { 0: 'strong' } } },
    { name: 'a list with one entry that is no field', details: { fields: ['strong', 'giant'] } },
  ])('gives none for $name', ({ details }) => {
    expect(named(details)).toEqual([]);
  });
});

describe('isOutcomeUnknown', () => {
  test.each<{ failure: ApiFailure; isUnknown: boolean }>([
    { failure: { kind: 'unreachable' }, isUnknown: true },
    { failure: { kind: 'timeout' }, isUnknown: true },
    { failure: { kind: 'aborted' }, isUnknown: true },
    { failure: { kind: 'unreadable', httpStatus: 200 }, isUnknown: true },
    { failure: { kind: 'invalid_call', part: 'answer' }, isUnknown: true },
    { failure: { kind: 'invalid_call', part: 'path' }, isUnknown: false },
    { failure: { kind: 'invalid_call', part: 'body' }, isUnknown: false },
    {
      failure: { kind: 'no_backend', failure: { code: 'stopped', detail: '' } },
      isUnknown: false,
    },
  ])('of $failure is $isUnknown', ({ failure, isUnknown }) => {
    expect(isOutcomeUnknown(failed(failure))).toBe(isUnknown);
  });

  test.each([404, 409, 500])('of a refusal with status %i is false', (httpStatus) => {
    expect(isOutcomeUnknown(refused(httpStatus, 'any.code'))).toBe(false);
  });
});
