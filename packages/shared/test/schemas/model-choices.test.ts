import { describe, expect, test } from 'vitest';
import {
  MODEL_ID_MAX_CHARACTERS,
  MODEL_NEEDED_MESSAGE,
  modelChoiceInput,
  modelFieldParams,
  SERVICE_NEEDED_MESSAGE,
} from '../../src/schemas/model-choices.ts';

const SERVICE_ID = '0190a0f0-0000-7000-8000-000000000001';
const choice = { serviceId: SERVICE_ID, modelId: 'vendor/model-1', params: {} };

/** The paths a refusal names, each once. */
function refusedAt(result: { error?: { issues: Array<{ path: PropertyKey[] }> } }): string[] {
  const issues = result.error?.issues ?? [];
  return [...new Set(issues.map((issue) => issue.path.join('.')))];
}

describe('modelChoiceInput', () => {
  test.each([
    ['no settings', {}],
    ['the least temperature', { temperature: 0 }],
    ['the greatest temperature', { temperature: 2 }],
    ['no temperature at all', { temperature: null }],
    ['the least output limit', { maxOutputTokens: 1 }],
    ['the greatest output limit', { maxOutputTokens: 200_000 }],
    ['one call at once', { callsAtOnce: 1 }],
    ['the most calls at once', { callsAtOnce: 16 }],
    [
      'all five settings',
      {
        temperature: 0.7,
        maxOutputTokens: 4000,
        callsAtOnce: 4,
        reasoning: 'high',
        serviceTier: 'flex',
      },
    ],
  ])('takes %s', (_, params) => {
    expect(modelChoiceInput.parse({ ...choice, params })).toEqual({ ...choice, params });
  });

  test('takes a cleared choice', () => {
    const cleared = { serviceId: null, modelId: null, params: {} };
    expect(modelChoiceInput.parse(cleared)).toEqual(cleared);
  });

  test('takes a model id of the greatest length', () => {
    const modelId = 'm'.repeat(MODEL_ID_MAX_CHARACTERS);
    expect(modelChoiceInput.parse({ ...choice, modelId }).modelId).toBe(modelId);
  });

  // A fallback model is not part of a choice: one sent is dropped, never stored or returned.
  test('drops a field it does not know, at the top and among the settings', () => {
    const sent = {
      ...choice,
      fallback: 'vendor/model-2',
      params: { chunkSize: 40, callsAtOnce: 2 },
    };
    const parsed = modelChoiceInput.parse(sent);
    expect(parsed).toEqual({ ...choice, params: { callsAtOnce: 2 } });
    expect(parsed).not.toHaveProperty('fallback');
    expect(parsed.params).not.toHaveProperty('chunkSize');
  });

  test.each([
    [
      'a temperature below zero',
      { ...choice, params: { temperature: -0.1 } },
      'params.temperature',
    ],
    ['a temperature above two', { ...choice, params: { temperature: 2.1 } }, 'params.temperature'],
    [
      'no room for an answer',
      { ...choice, params: { maxOutputTokens: 0 } },
      'params.maxOutputTokens',
    ],
    [
      'an output limit that is not whole',
      { ...choice, params: { maxOutputTokens: 1.5 } },
      'params.maxOutputTokens',
    ],
    [
      'an output limit above the greatest',
      { ...choice, params: { maxOutputTokens: 200_001 } },
      'params.maxOutputTokens',
    ],
    ['no call at once', { ...choice, params: { callsAtOnce: 0 } }, 'params.callsAtOnce'],
    [
      'more calls at once than the most',
      { ...choice, params: { callsAtOnce: 17 } },
      'params.callsAtOnce',
    ],
    [
      'a reasoning effort outside the list',
      { ...choice, params: { reasoning: 'max' } },
      'params.reasoning',
    ],
    [
      'the default tier by name',
      { ...choice, params: { serviceTier: 'default' } },
      'params.serviceTier',
    ],
    ['no settings object', { serviceId: SERVICE_ID, modelId: 'vendor/model-1' }, 'params'],
    ['a service id that is not a uuid', { ...choice, serviceId: 'service-1' }, 'serviceId'],
    ['an empty model id', { ...choice, modelId: '' }, 'modelId'],
    [
      'a model id longer than the greatest',
      { ...choice, modelId: 'm'.repeat(MODEL_ID_MAX_CHARACTERS + 1) },
      'modelId',
    ],
    ['a model id with a null character', { ...choice, modelId: 'vendor/\u0000model' }, 'modelId'],
    [
      'a model id with a lone half of a surrogate pair',
      { ...choice, modelId: 'vendor/model-\uD83D' },
      'modelId',
    ],
    ['a model id of spaces alone', { ...choice, modelId: '   ' }, 'modelId'],
    ['a model id of white space alone', { ...choice, modelId: '\t \u00A0' }, 'modelId'],
    ['a model id with a line feed', { ...choice, modelId: 'vendor/\nmodel' }, 'modelId'],
    ['a model id with a carriage return', { ...choice, modelId: 'vendor/model\r' }, 'modelId'],
    ['a model id with a line separator', { ...choice, modelId: 'vendor/\u2028model' }, 'modelId'],
  ])('refuses %s', (_, input, path) => {
    expect(refusedAt(modelChoiceInput.safeParse(input))).toEqual([path]);
  });

  test('refuses a service without its model, at the model', () => {
    const result = modelChoiceInput.safeParse({ ...choice, modelId: null });
    expect(refusedAt(result)).toEqual(['modelId']);
    expect(result.error?.issues[0]?.message).toBe(MODEL_NEEDED_MESSAGE);
  });

  test('refuses a model without its service, at the service', () => {
    const result = modelChoiceInput.safeParse({ ...choice, serviceId: null });
    expect(refusedAt(result)).toEqual(['serviceId']);
    expect(result.error?.issues[0]?.message).toBe(SERVICE_NEEDED_MESSAGE);
  });
});

describe('modelFieldParams', () => {
  test('takes each of the five fields', () => {
    for (const field of ['junior', 'middle', 'strong', 'uncensored', 'extraction_agent']) {
      expect(modelFieldParams.parse({ field })).toEqual({ field });
    }
  });

  // The refusal goes back in an answer: it names the field, not what was sent in its place.
  test('refuses a field outside the five without repeating it', () => {
    const sent = 'field-sent-in-place-of-one';
    const result = modelFieldParams.safeParse({ field: sent });
    expect(refusedAt(result)).toEqual(['field']);
    expect(JSON.stringify(result.error?.issues)).not.toContain(sent);
  });
});
