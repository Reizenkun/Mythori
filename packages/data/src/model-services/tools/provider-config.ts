import type { MasterKey } from '../../keys/index.ts';
import { decryptServiceKey } from '../../keys/index.ts';
import type { ProviderConfig } from '../../model-layer/index.ts';
import type { ServiceRow } from '../types/model-services.ts';

/**
 * The service as the model layer takes it, its key read back with the master key; a service
 * without a key has none. Throws KeyUnreadableError when the stored key cannot be read.
 */
export function providerConfigOf(service: ServiceRow, masterKey: MasterKey): ProviderConfig {
  const apiKey =
    service.keyCipher === null ? null : decryptServiceKey(masterKey, service.keyCipher);
  return {
    kind: service.kind,
    name: service.name,
    baseUrl: service.baseUrl,
    apiKey,
    headers: service.headers,
    structuredMode: service.structuredMode ?? undefined,
  };
}
