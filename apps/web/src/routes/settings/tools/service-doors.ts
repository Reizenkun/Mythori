import { z } from 'zod';
import { request } from '../../../lib/tools/api/index.ts';
import type { ServiceDoors } from '../types/services.ts';
import { SERVICES_PATH, serviceCard, serviceCards } from './answers.ts';

/** The doors of the real window: the backend's routes of the model services. */
export function windowServiceDoors(): ServiceDoors {
  return {
    list: () => request({ method: 'GET', path: SERVICES_PATH, answer: serviceCards }),
    add: (draft) =>
      request({ method: 'POST', path: SERVICES_PATH, body: draft, answer: serviceCard }),
    check: (id) =>
      request({ method: 'POST', path: `${SERVICES_PATH}/${id}/check`, answer: serviceCard }),
    replaceKey: (id, update) =>
      request({
        method: 'PATCH',
        path: `${SERVICES_PATH}/${id}`,
        body: update,
        answer: serviceCard,
      }),
    remove: (id) =>
      request({ method: 'DELETE', path: `${SERVICES_PATH}/${id}`, answer: z.unknown() }),
  };
}
