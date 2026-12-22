import type { ApiAnswer } from '../../../lib/types/api.ts';
import type { ListState, ServiceCard, ServiceDoors, Services } from '../types/services.ts';

function afterLoad(answer: ApiAnswer<ServiceCard[]>): ListState {
  if (answer.status === 'ok') {
    return { step: 'ready', services: answer.value };
  }
  return { step: 'failed', trouble: answer };
}

class ServicesState implements Services {
  list = $state.raw<ListState>({ step: 'loading' });
  isGone = $state.raw(false);

  readonly #doors: ServiceDoors;
  #isLoading = false;
  #isStopped = false;

  constructor(doors: ServiceDoors) {
    this.#doors = doors;
  }

  async load(): Promise<void> {
    const isReady = this.list.step === 'ready';
    if (isReady || this.#isLoading || this.#isStopped) {
      return;
    }
    this.#isLoading = true;
    this.list = { step: 'loading' };
    this.isGone = false;
    const answer = await this.#doors.list();
    if (this.#isStopped) {
      return;
    }
    this.#isLoading = false;
    this.list = afterLoad(answer);
  }

  stop(): void {
    this.#isStopped = true;
  }
}

/** The model services as the page shows them. Nothing is asked before load(). */
export function createServices(doors: ServiceDoors): Services {
  return new ServicesState(doors);
}
