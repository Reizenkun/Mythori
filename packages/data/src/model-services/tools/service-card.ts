import { isPlainHttpOutside } from '@mythori/shared/tools/service-address.ts';
import type { ModelService, ServiceCheckFailure } from '@mythori/shared/types/model-services.ts';
import type { ServiceRow } from '../types/model-services.ts';

/**
 * The service as the API shows it: the only way a row leaves the part. Of the key it shows only
 * the last characters; the cipher is read only to tell a key from none.
 */
export function cardOf(row: ServiceRow): ModelService {
  const hasKey = row.keyCipher !== null;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    baseUrl: row.baseUrl,
    keyHint: hasKey ? row.keyHint : null,
    structuredMode: row.structuredMode,
    enabled: row.enabled,
    status: row.status,
    // Only saveCheck writes the detail, and only from a ServiceCheckFailure.
    statusDetail: row.statusDetail as ServiceCheckFailure | null,
    checkedAt: row.checkedAt === null ? null : row.checkedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    isPlainHttpOutside: isPlainHttpOutside(row.baseUrl),
  };
}
