import { isServiceKey } from '@mythori/shared/tools/service-key.ts';
import type { MasterKey } from '../../keys/index.ts';
import { decryptServiceKey, KeyUnreadableError } from '../../keys/index.ts';
import type { ProviderConfig } from '../../model-layer/index.ts';
import type { ServiceRow } from '../types/model-services.ts';

/**
 * The service as the model layer takes it, its key read back with the master key; a service
 * without a key has none. Throws KeyUnreadableError when the stored key cannot be read, or
 * holds a character a request header cannot carry: Node refuses some of those with an error
 * that quotes the key.
 */
export function providerConfigOf(service: ServiceRow, masterKey: MasterKey): ProviderConfig {
  const apiKey =
    service.keyCipher === null ? null : decryptServiceKey(masterKey, service.keyCipher);
  if (apiKey !== null && !isServiceKey(apiKey)) {
    throw new KeyUnreadableError('not_sendable');
  }
  return {
    kind: service.kind,
    name: service.name,
    baseUrl: service.baseUrl,
    apiKey,
    headers: service.headers,
    structuredMode: service.structuredMode ?? undefined,
  };
}
