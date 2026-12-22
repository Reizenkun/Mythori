import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type { ModelChoice } from '@mythori/shared/types/model-choices.ts';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { windowChoiceDoors } from '../../tools/choice-doors.ts';
import { backendModel, fiveChoices } from '../fakes/model-choices.ts';
import { FIRST_ID } from '../fakes/service-cards.ts';

const TOKEN = '0123456789abcdef'.repeat(4);
const BACKEND = 'http://127.0.0.1:4100';
const UNREADABLE = { status: 'failed', failure: { kind: 'unreadable', httpStatus: 200 } };

const STRONG: ModelChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: 'vendor/large:beta',
  params: {
    temperature: null,
    maxOutputTokens: 8000,
    callsAtOnce: 4,
    reasoning: 'high',
    serviceTier: 'flex',
  },
};

beforeEach(() => {
  fakeShell(() => ({ port: 4100, token: TOKEN }));
});

afterEach(() => {
  removeFakeShell();
});

test('list() reads the five choices, with the launch token', async () => {
  const calls = stubFetch(() => Response.json(fiveChoices(STRONG)));

  const answer = await windowChoiceDoors().list();

  expect(answer).toEqual({ status: 'ok', value: fiveChoices(STRONG) });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    url: `${BACKEND}/api/model-choices`,
    method: 'GET',
    body: null,
  });
  expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
});

test('set() puts the choice alone at its field, with the launch token', async () => {
  const calls = stubFetch(() => Response.json(STRONG));

  const answer = await windowChoiceDoors().set(STRONG);

  expect(answer).toEqual({ status: 'ok', value: STRONG });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    url: `${BACKEND}/api/model-choices/strong`,
    method: 'PUT',
  });
  expect(JSON.parse(calls[0]?.body ?? '')).toStrictEqual({
    serviceId: FIRST_ID,
    modelId: 'vendor/large:beta',
    params: STRONG.params,
  });
  expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
});

test('models() reads of each model its id and its name alone, with the launch token', async () => {
  const named = { id: 'large', name: 'Large' };
  const nameless = { id: 'small', name: null };
  const calls = stubFetch(() => Response.json([backendModel(named), backendModel(nameless)]));

  const answer = await windowChoiceDoors().models(FIRST_ID);

  expect(answer).toStrictEqual({ status: 'ok', value: [named, nameless] });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    url: `${BACKEND}/api/model-services/${FIRST_ID}/models`,
    method: 'GET',
    body: null,
  });
  expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
});

describe('a broken answer is unreadable', () => {
  test.each([
    { name: 'an unknown field', change: { field: 'senior' } },
    { name: 'a service that is no uuid', change: { serviceId: '17' } },
    { name: 'no word on the model', change: { modelId: undefined } },
    { name: 'an unknown setting of a known name', change: { params: { reasoning: 'endless' } } },
  ])('a choice with $name', async ({ change }) => {
    const broken = { ...STRONG, ...change };

    stubFetch(() => Response.json([...fiveChoices(), broken]));
    expect(await windowChoiceDoors().list()).toEqual(UNREADABLE);
    stubFetch(() => Response.json(broken));
    expect(await windowChoiceDoors().set(STRONG)).toEqual(UNREADABLE);
  });

  test.each([
    { name: 'without an id', broken: { name: 'Large' } },
    { name: 'without a word on its name', broken: { id: 'large' } },
  ])('a model $name', async ({ broken }) => {
    stubFetch(() => Response.json([backendModel({ id: 'small', name: null }), broken]));

    expect(await windowChoiceDoors().models(FIRST_ID)).toEqual(UNREADABLE);
  });
});
