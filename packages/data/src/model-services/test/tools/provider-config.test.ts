import { randomUUIDv7 } from 'node:crypto';
import { expect, test } from 'vitest';
import { encryptServiceKey, KeyUnreadableError, randomMasterKey } from '../../../keys/index.ts';
import { holdsPieceOf } from '../../../model-layer/test/key-pieces.ts';
import { providerConfigOf } from '../../tools/provider-config.ts';
import type { ServiceRow } from '../../types/model-services.ts';

const SERVICE_KEY = 'sk-test-0123456789abcdefghij-wxyz';
const ADDRESS = 'http://127.0.0.1:8080/v1';
const masterKey = randomMasterKey();

function aService(fields: Partial<ServiceRow> = {}): ServiceRow {
  const key = encryptServiceKey(masterKey, SERVICE_KEY);
  return {
    id: randomUUIDv7(),
    workspaceId: randomUUIDv7(),
    name: 'local',
    kind: 'openai-compatible',
    baseUrl: ADDRESS,
    keyCipher: key.cipher,
    keyHint: key.hint,
    headers: { 'x-team': 'translators' },
    structuredMode: 'native',
    enabled: true,
    status: 'unchecked',
    statusDetail: null,
    checkedAt: null,
    createdAt: new Date(),
    ...fields,
  };
}

/** The error the service's stored key is refused with; any other outcome fails the test. */
function refusalOf(service: ServiceRow): KeyUnreadableError {
  try {
    providerConfigOf(service, masterKey);
  } catch (error) {
    if (error instanceof KeyUnreadableError) return error;
    throw error;
  }
  throw new Error('the stored key was read');
}

test('a service with a key is set up with the key read back', () => {
  expect(providerConfigOf(aService(), masterKey)).toEqual({
    kind: 'openai-compatible',
    name: 'local',
    baseUrl: ADDRESS,
    apiKey: SERVICE_KEY,
    headers: { 'x-team': 'translators' },
    structuredMode: 'native',
  });
});

test('a service without a key is set up with none', () => {
  const service = aService({ keyCipher: null, keyHint: null });
  expect(providerConfigOf(service, masterKey).apiKey).toBeNull();
});

test('a key encrypted with another master key cannot be read', () => {
  const keyCipher = encryptServiceKey(randomMasterKey(), SERVICE_KEY).cipher;
  expect(() => providerConfigOf(aService({ keyCipher }), masterKey)).toThrow(KeyUnreadableError);
});

// A row stored before such keys were refused, or written past the check.
test.each([
  ['a space at its end', `${SERVICE_KEY} `],
  ['a tab at its start', `\t${SERVICE_KEY}`],
  ['a space inside', `sk-canary ${SERVICE_KEY}`],
  ['a line feed inside', `sk-canary\n${SERVICE_KEY}`],
  ['a null character inside', `sk-canary\u0000${SERVICE_KEY}`],
  ['a letter with an accent', `sk-canary\u00E9${SERVICE_KEY}`],
])('a stored key with %s cannot be read, and the error does not show it', (_, serviceKey) => {
  const keyCipher = encryptServiceKey(masterKey, serviceKey).cipher;
  const error = refusalOf(aService({ keyCipher }));
  expect(error.reason).toBe('not_sendable');
  expect(holdsPieceOf(error, serviceKey)).toBe(false);
});

test('a service with no structured mode of its own leaves the mode to its kind', () => {
  const config = providerConfigOf(aService({ structuredMode: null }), masterKey);
  expect(config.structuredMode).toBeUndefined();
});
