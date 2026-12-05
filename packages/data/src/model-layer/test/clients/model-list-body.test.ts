import { describe, expect, test } from 'vitest';
import { listModels, ModelListError } from '../../clients/model-list.ts';
import type { ProviderConfig } from '../../types/provider-factory.ts';

// Every reader takes the fields of an object: off null it threw a TypeError, which the check of a
// service passed on as a fault of the program, and off a number or a word it read an empty list.
const NOT_OBJECTS: [string, string][] = [
  ['null', 'null'],
  ['a number', '7'],
  ['a word', '"models"'],
  ['an array', '[]'],
];

const READERS: [string, ProviderConfig][] = [
  ['an Anthropic', { kind: 'anthropic', name: 'a', apiKey: 'k' }],
  ['a Google', { kind: 'google', name: 'g', apiKey: 'k' }],
  [
    'an OpenAI-style',
    { kind: 'openai-compatible', name: 'o', apiKey: 'k', baseUrl: 'http://localhost:1234/v1' },
  ],
];

function answering(text: string): typeof fetch {
  return async () => new Response(text, { status: 200 });
}

describe.each(READERS)('%s list', (_, provider) => {
  test.each(NOT_OBJECTS)('whose body is %s is a bad answer', async (_, text) => {
    const run = listModels(provider, answering(text));
    await expect(run).rejects.toBeInstanceOf(ModelListError);
    await expect(run).rejects.toMatchObject({ code: 'provider.bad_response' });
  });
});
