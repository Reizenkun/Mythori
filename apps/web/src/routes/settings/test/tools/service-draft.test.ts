import { serviceInput } from '@mythori/shared/schemas/model-services.ts';
import type { ModelServiceInput, ServiceKind } from '@mythori/shared/types/model-services.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { faultsOf, readDraft } from '../../tools/service-draft.ts';
import type { DraftText } from '../../types/services.ts';

const ADDRESS = 'https://models.example/v1';
const NAMED_KINDS: ServiceKind[] = ['anthropic', 'openai', 'google', 'openrouter'];

function typed(changes: Partial<DraftText> = {}): DraftText {
  return { kind: 'anthropic', name: 'Main service', address: '', key: 'a-key', ...changes };
}

// Has the shared schema refuse whatever it is given, for the parts at these paths.
function refuseAt(...paths: PropertyKey[][]): void {
  const refusing = z.custom<ModelServiceInput>().superRefine((_, context) => {
    for (const path of paths) {
      context.addIssue({ code: 'custom', path, message: 'refused' });
    }
  });
  vi.spyOn(serviceInput, 'safeParse').mockImplementation((value) => refusing.safeParse(value));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a draft that is ready', () => {
  test.each(NAMED_KINDS)('%s: an address that was typed is not sent', (kind) => {
    expect(readDraft(typed({ kind, address: ADDRESS }))).toEqual({
      kind: 'ready',
      draft: { name: 'Main service', kind, baseUrl: null, apiKey: 'a-key' },
    });
  });

  test('a service of another kind takes the address', () => {
    expect(readDraft(typed({ kind: 'openai-compatible', address: ADDRESS }))).toEqual({
      kind: 'ready',
      draft: { name: 'Main service', kind: 'openai-compatible', baseUrl: ADDRESS, apiKey: 'a-key' },
    });
  });

  test('a service of another kind may have no key', () => {
    const text = typed({ kind: 'openai-compatible', address: ADDRESS, key: '  ' });

    expect(readDraft(text)).toMatchObject({ kind: 'ready', draft: { apiKey: null } });
  });

  test('the blanks around a name are dropped', () => {
    expect(readDraft(typed({ name: '  Main service \t' }))).toMatchObject({
      kind: 'ready',
      draft: { name: 'Main service' },
    });
  });
});

describe('a draft with a fault', () => {
  test.each(['ftp://x', 'not an address', 'http://user:pw@host', '', '  '])(
    'the address "%s"',
    (address) => {
      expect(readDraft(typed({ kind: 'openai-compatible', address }))).toEqual({
        kind: 'faulty',
        faults: ['address'],
      });
    },
  );

  test.each(NAMED_KINDS)('%s: all blank lacks a name and a key', (kind) => {
    expect(readDraft({ kind, name: ' ', address: ' ', key: ' ' })).toEqual({
      kind: 'faulty',
      faults: ['name', 'key_missing'],
    });
  });

  test('another kind: all blank lacks a name and an address', () => {
    expect(readDraft({ kind: 'openai-compatible', name: '', address: '', key: '' })).toEqual({
      kind: 'faulty',
      faults: ['name', 'address'],
    });
  });

  test('a key with a space inside is a key of a wrong form', () => {
    expect(readDraft(typed({ key: 'a key' }))).toEqual({ kind: 'faulty', faults: ['key_form'] });
  });

  test('a missing key is not also told as a key of a wrong form', () => {
    refuseAt(['apiKey'], ['name']);

    expect(readDraft(typed({ key: '' }))).toEqual({
      kind: 'faulty',
      faults: ['name', 'key_missing'],
    });
  });

  test('what the schema refuses is never ready, whatever it refuses', () => {
    refuseAt([]);

    expect(readDraft(typed())).toEqual({ kind: 'faulty', faults: ['other'] });
  });
});

describe('faultsOf', () => {
  test.each([
    { path: ['name'], fault: 'name' },
    { path: ['baseUrl'], fault: 'address' },
    { path: ['apiKey'], fault: 'key_form' },
    { path: ['structuredMode'], fault: 'other' },
    { path: [], fault: 'other' },
  ])('an issue at $path is the fault $fault', ({ path, fault }) => {
    expect(faultsOf([{ path }])).toEqual([fault]);
  });

  test('each fault is told once, in the order of the form', () => {
    const paths = [[], ['apiKey'], ['baseUrl'], ['name'], ['kind'], ['apiKey'], ['name']];

    expect(faultsOf(paths.map((path) => ({ path })))).toEqual([
      'name',
      'address',
      'key_form',
      'other',
    ]);
  });

  test('no issue is no fault', () => {
    expect(faultsOf([])).toEqual([]);
  });
});
