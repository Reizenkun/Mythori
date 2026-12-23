import type { ModelService } from '@mythori/shared/types/model-services.ts';
import type { ServiceCard } from '../../types/services.ts';

export const FIRST_ID = '3f0a5b52-8c1d-4e67-9a2b-5d1c7e9f0a11';
export const SECOND_ID = 'a94c1e07-2b6f-4d38-8e55-0c7b3f2d6e22';

/** A model service as the backend sends it, with a key saved. */
export function backendService(changes: Partial<ModelService> = {}): ModelService {
  return {
    id: FIRST_ID,
    name: 'Main service',
    kind: 'anthropic',
    baseUrl: null,
    keyHint: 'wxyz',
    structuredMode: 'native',
    enabled: true,
    status: 'unchecked',
    statusDetail: null,
    checkedAt: null,
    createdAt: '2026-12-22T01:02:03.000Z',
    isPlainHttpOutside: false,
    ...changes,
  };
}

/** The same service as the page holds it. */
export function card(changes: Partial<ServiceCard> = {}): ServiceCard {
  return {
    id: FIRST_ID,
    name: 'Main service',
    kind: 'anthropic',
    baseUrl: null,
    hasKey: true,
    status: 'unchecked',
    statusDetail: null,
    isPlainHttpOutside: false,
    ...changes,
  };
}
