import { randomUUIDv7 } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { encryptServiceKey, randomMasterKey } from '../../../keys/index.ts';
import { DEFAULT_BASE_URLS } from '../../../model-layer/index.ts';
import { cardOf } from '../../tools/service-card.ts';
import type { ServiceRow } from '../../types/model-services.ts';

const SERVICE_KEY = 'sk-secret-key-5678';
const CREATED_AT = '2026-12-01T09:30:00.000Z';
const CHECKED_AT = '2026-12-02T10:15:30.123Z';
const masterKey = randomMasterKey();

function aRow(fields: Partial<ServiceRow> = {}): ServiceRow {
  return {
    id: randomUUIDv7(),
    workspaceId: randomUUIDv7(),
    name: 'local',
    kind: 'openai-compatible',
    baseUrl: 'http://localhost:1234/v1',
    keyCipher: null,
    keyHint: null,
    headers: {},
    structuredMode: null,
    enabled: true,
    status: 'unchecked',
    statusDetail: null,
    checkedAt: null,
    createdAt: new Date(CREATED_AT),
    ...fields,
  };
}

function rowWithKey(serviceKey: string): ServiceRow {
  const key = encryptServiceKey(masterKey, serviceKey);
  return aRow({ keyCipher: key.cipher, keyHint: key.hint });
}

describe('cardOf', () => {
  test('shows the service with neither its cipher nor its key', () => {
    const row = rowWithKey(SERVICE_KEY);
    const card = cardOf(row);
    expect(card).toEqual({
      id: row.id,
      name: 'local',
      kind: 'openai-compatible',
      baseUrl: 'http://localhost:1234/v1',
      keyHint: '5678',
      structuredMode: null,
      enabled: true,
      status: 'unchecked',
      statusDetail: null,
      checkedAt: null,
      createdAt: CREATED_AT,
      isPlainHttpOutside: false,
    });
    const text = JSON.stringify(card);
    expect(text).not.toContain('keyCipher');
    expect(text).not.toContain(row.keyCipher);
    expect(text).not.toContain(SERVICE_KEY);
    expect(text).not.toContain('workspaceId');
  });

  test('a service with no key has a null hint', () => {
    expect(cardOf(aRow()).keyHint).toBeNull();
  });

  test('a key too short to show any of has an empty hint', () => {
    expect(cardOf(rowWithKey('short')).keyHint).toBe('');
  });

  test('a key shows its last four characters', () => {
    expect(cardOf(rowWithKey(SERVICE_KEY)).keyHint).toBe('5678');
  });

  test('a checked service gives its dates as ISO text, and why its check failed', () => {
    const row = aRow({
      status: 'error',
      statusDetail: 'key_rejected',
      checkedAt: new Date(CHECKED_AT),
    });
    expect(cardOf(row)).toMatchObject({
      status: 'error',
      statusDetail: 'key_rejected',
      checkedAt: CHECKED_AT,
      createdAt: CREATED_AT,
    });
  });

  test.each([
    ['http://192.168.1.20:8080/v1', true],
    ['http://models.example/v1', true],
    ['http://localhost:1234/v1', false],
    ['http://127.0.0.1:1234/v1', false],
    ['https://models.example/v1', false],
    [null, false],
  ])('the stored address %s is plain http outside: %s', (baseUrl, isOutside) => {
    expect(cardOf(aRow({ baseUrl })).isPlainHttpOutside).toBe(isOutside);
  });

  // A service with no address is shown no warning: that holds while every default address is https.
  test('every default address is https', () => {
    for (const address of Object.values(DEFAULT_BASE_URLS)) {
      if (address !== null) {
        expect(address.startsWith('https:')).toBe(true);
      }
    }
  });
});
