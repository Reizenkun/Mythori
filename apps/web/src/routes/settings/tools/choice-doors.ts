import { request } from '../../../lib/tools/api/index.ts';
import type { ChoiceDoors } from '../types/choices.ts';
import { CHOICES_PATH, fieldChoice, fieldChoices, modelOptions, SERVICES_PATH } from './answers.ts';

/** The doors of the real window: the backend's routes of the model choices and of a service's models. */
export function windowChoiceDoors(): ChoiceDoors {
  return {
    list: () => request({ method: 'GET', path: CHOICES_PATH, answer: fieldChoices }),
    set: ({ field, serviceId, modelId, params }) =>
      request({
        method: 'PUT',
        path: `${CHOICES_PATH}/${field}`,
        body: { serviceId, modelId, params },
        answer: fieldChoice,
      }),
    models: (serviceId) =>
      request({
        method: 'GET',
        path: `${SERVICES_PATH}/${serviceId}/models`,
        answer: modelOptions,
      }),
  };
}
