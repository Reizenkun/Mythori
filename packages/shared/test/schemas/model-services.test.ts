import { describe, expect, test } from 'vitest';
import {
  KEY_CHARACTERS_MESSAGE,
  KEY_WITH_ADDRESS_MESSAGE,
  needsAddress,
  serviceCheckFailure,
  serviceInput,
  serviceKind,
  serviceParams,
  serviceUpdate,
} from '../../src/schemas/model-services.ts';

const input = { name: 'Local', kind: 'openai', baseUrl: null, apiKey: 'sk-test-key' };

function issuePathsOf(result: { error?: { issues: Array<{ path: PropertyKey[] }> } }): string[] {
  const issues = result.error?.issues ?? [];
  return issues.map((issue) => issue.path.join('.'));
}

describe('serviceInput', () => {
  test('trims the name and refuses an empty one', () => {
    expect(serviceInput.parse({ ...input, name: '  Local  ' }).name).toBe('Local');
    expect(issuePathsOf(serviceInput.safeParse({ ...input, name: '   ' }))).toEqual(['name']);
  });

  test('trims the key, refuses a blank one and takes no key as null', () => {
    expect(serviceInput.parse({ ...input, apiKey: '  sk-test-key  ' }).apiKey).toBe('sk-test-key');
    expect(issuePathsOf(serviceInput.safeParse({ ...input, apiKey: '  ' }))).toEqual(['apiKey']);
    expect(serviceInput.parse({ ...input, apiKey: null }).apiKey).toBeNull();
  });

  test('trims the address and refuses an empty, a blank or a foreign one', () => {
    const spaced = { ...input, baseUrl: '  http://127.0.0.1:8080/v1  ' };
    expect(serviceInput.parse(spaced).baseUrl).toBe('http://127.0.0.1:8080/v1');
    for (const baseUrl of ['', '   ', 'ftp://example.com', 'http://user:pass@example.com/v1']) {
      expect(issuePathsOf(serviceInput.safeParse({ ...input, baseUrl }))).toEqual(['baseUrl']);
    }
  });

  test('asks an openai-compatible service for an address, at baseUrl', () => {
    const result = serviceInput.safeParse({ ...input, kind: 'openai-compatible' });
    expect(issuePathsOf(result)).toEqual(['baseUrl']);
  });

  test('takes an openrouter service without an address', () => {
    expect(serviceInput.safeParse({ ...input, kind: 'openrouter' }).success).toBe(true);
  });

  test('drops an unknown field', () => {
    const parsed = serviceInput.parse({ ...input, headers: { 'x-extra': 'yes' } });
    expect(parsed).toEqual(input);
  });
});

describe('serviceUpdate', () => {
  test('refuses an update with no field', () => {
    expect(serviceUpdate.safeParse({}).success).toBe(false);
  });

  test('takes an update that removes the key', () => {
    expect(serviceUpdate.parse({ apiKey: null })).toEqual({ apiKey: null });
  });

  test('refuses a key without the address it is for', () => {
    const result = serviceUpdate.safeParse({ apiKey: 'sk-test-key' });
    expect(issuePathsOf(result)).toEqual(['baseUrl']);
    expect(result.error?.issues[0]?.message).toBe(KEY_WITH_ADDRESS_MESSAGE);
  });

  test.each([
    ['an address', 'https://models.example/v1'],
    ['no address, the default one', null],
  ])('takes a key with %s', (_, baseUrl) => {
    const update = { apiKey: 'sk-test-key', baseUrl };
    expect(serviceUpdate.parse(update)).toEqual(update);
  });

  test('refuses an update whose only field is unknown', () => {
    expect(serviceUpdate.safeParse({ kind: 'openai' }).success).toBe(false);
  });
});

describe('a key a request header cannot carry unchanged', () => {
  const schemas = [
    ['a new service', serviceInput, input],
    ['a change', serviceUpdate, { baseUrl: null }],
  ] as const;
  const keys = [
    ['a line feed', 'sk-test\nkey'],
    ['a space inside', 'sk-test key'],
    ['a Cyrillic letter', 'sk-test-\u0436'],
  ] as const;
  const rows = schemas.flatMap(([name, schema, fields]) =>
    keys.map(([fault, apiKey]) => ({ name, schema, fields, fault, apiKey })),
  );

  test.each(rows)('is refused in $name at the key: $fault', ({ schema, fields, apiKey }) => {
    const result = schema.safeParse({ ...fields, apiKey });
    expect(result.error?.issues).toMatchObject([
      { path: ['apiKey'], message: KEY_CHARACTERS_MESSAGE },
    ]);
  });

  test.each(schemas)(
    'is taken in %s once its trailing line feed is trimmed',
    (_, schema, fields) => {
      const parsed = schema.parse({ ...fields, apiKey: 'sk-test-key\n' });
      expect(parsed.apiKey).toBe('sk-test-key');
    },
  );
});

test('a check may fail because the service redirected it', () => {
  expect(serviceCheckFailure.parse('redirected')).toBe('redirected');
});

describe('serviceParams', () => {
  test('takes a uuid and refuses other text', () => {
    const id = '0b5c6a7e-3f1d-4c2b-9a8e-1d2c3b4a5f6e';
    expect(serviceParams.safeParse({ id }).success).toBe(true);
    expect(serviceParams.safeParse({ id: 'service-1' }).success).toBe(false);
  });
});

describe('needsAddress', () => {
  const kinds = [
    { kind: 'anthropic', isNeeded: false },
    { kind: 'openai', isNeeded: false },
    { kind: 'google', isNeeded: false },
    { kind: 'openrouter', isNeeded: false },
    { kind: 'openai-compatible', isNeeded: true },
  ] as const;

  test.each(kinds)('tells whether a $kind service needs an address', ({ kind, isNeeded }) => {
    expect(needsAddress(kind)).toBe(isNeeded);
  });

  test('is told for every kind', () => {
    expect(kinds.map((row) => row.kind)).toEqual(serviceKind.options);
  });
});
