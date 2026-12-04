import { randomUUIDv7 } from 'node:crypto';
import { expect, test } from 'vitest';
import { encryptServiceKey, KeyUnreadableError, randomMasterKey } from '../../../keys/index.ts';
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

test('a service with no structured mode of its own leaves the mode to its kind', () => {
  const config = providerConfigOf(aService({ structuredMode: null }), masterKey);
  expect(config.structuredMode).toBeUndefined();
});
