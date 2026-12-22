import { LOCATION_PATH, locationAnswer } from '@mythori/shared/contract/location.ts';
import { request } from '../../lib/tools/api/index.ts';
import type { SetupDoors } from '../types/setup.ts';

/** The doors of the real window: the backend's routes, a timer and the machine's clock. */
export function windowDoors(): SetupDoors {
  return {
    location: () => request({ method: 'GET', path: LOCATION_PATH, answer: locationAnswer }),
    choose: (folder) =>
      request({ method: 'POST', path: LOCATION_PATH, body: { folder }, answer: locationAnswer }),
    wait: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    now: () => Date.now(),
  };
}
