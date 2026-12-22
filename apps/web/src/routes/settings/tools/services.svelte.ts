import type { ApiAnswer } from '../../../lib/types/api.ts';
import type { Trouble } from '../../../lib/types/trouble.ts';
import type {
  AddOutcome,
  CardAction,
  CardNote,
  DraftText,
  ListState,
  ServiceCard,
  ServiceDoors,
  Services,
} from '../types/services.ts';
import { readDraft } from './service-draft.ts';

const NOT_FOUND = 404;
const CONFLICT = 409;
const CHANGED = 'service.changed';

function afterLoad(answer: ApiAnswer<ServiceCard[]>): ListState {
  if (answer.status === 'ok') {
    return { step: 'ready', services: answer.value };
  }
  return { step: 'failed', trouble: answer };
}

function hasCard(list: ListState, id: string): boolean {
  return list.step === 'ready' && list.services.some((service) => service.id === id);
}

// The card takes the place of the card of its id; a card of a new id comes last.
function withCard(list: ListState, card: ServiceCard): ListState {
  if (list.step !== 'ready') {
    return list;
  }
  if (!hasCard(list, card.id)) {
    return { step: 'ready', services: [...list.services, card] };
  }
  const services = list.services.map((service) => (service.id === card.id ? card : service));
  return { step: 'ready', services };
}

function withoutCard(list: ListState, id: string): ListState {
  if (list.step !== 'ready') {
    return list;
  }
  return { step: 'ready', services: list.services.filter((service) => service.id !== id) };
}

function without<T>(byId: Readonly<Record<string, T>>, id: string): Readonly<Record<string, T>> {
  return Object.fromEntries(Object.entries(byId).filter(([key]) => key !== id));
}

function isNotFound(trouble: Trouble): boolean {
  return trouble.status === 'refused' && trouble.refusal.httpStatus === NOT_FOUND;
}

function isChanged(trouble: Trouble): boolean {
  if (trouble.status !== 'refused') {
    return false;
  }
  const { httpStatus, code } = trouble.refusal;
  return httpStatus === CONFLICT && code === CHANGED;
}

function noteAfterCheck(trouble: Trouble): CardNote {
  return isChanged(trouble) ? { kind: 'changed' } : { kind: 'trouble', action: 'check', trouble };
}

// Whether the backend may hold other services than the page shows. A call without an answer may
// have been carried out.
function isListInDoubt(trouble: Trouble): boolean {
  return trouble.status === 'failed' || isNotFound(trouble) || isChanged(trouble);
}

class ServicesState implements Services {
  list = $state.raw<ListState>({ step: 'loading' });
  busy = $state.raw<Readonly<Record<string, CardAction>>>({});
  notes = $state.raw<Readonly<Record<string, CardNote>>>({});
  isGone = $state.raw(false);
  isAdding = $state.raw(false);

  readonly #doors: ServiceDoors;
  #isLoading = false;
  #isStopped = false;
  #isReading = false;
  // The page changed, or asked for another reading, after the reading that is out was sent.
  #isReadingOld = false;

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

  async add(text: DraftText): Promise<AddOutcome> {
    if (this.#isStopped || this.isAdding || this.list.step !== 'ready') {
      return { kind: 'busy' };
    }
    const reading = readDraft(text);
    if (reading.kind === 'faulty') {
      return { kind: 'invalid', faults: reading.faults };
    }
    this.isAdding = true;
    const answer = await this.#doors.add(reading.draft);
    if (!this.#isStopped) {
      this.isAdding = false;
      this.#takeAdded(answer);
    }
    return answer.status === 'ok' ? { kind: 'added' } : { kind: 'trouble', trouble: answer };
  }

  async check(id: string): Promise<void> {
    if (!this.#begin(id, 'check')) {
      return;
    }
    const answer = await this.#doors.check(id);
    if (this.#isStopped) {
      return;
    }
    this.#end(id, 'check');
    if (answer.status === 'ok') {
      this.#takeCard(answer.value);
      return;
    }
    if (isNotFound(answer)) {
      this.list = withoutCard(this.list, id);
      this.isGone = true;
    } else {
      this.notes = { ...this.notes, [id]: noteAfterCheck(answer) };
    }
    if (isListInDoubt(answer)) {
      await this.#readAgain();
    }
  }

  stop(): void {
    this.#isStopped = true;
  }

  // Marks the card as busy; false when no action may start on it.
  #begin(id: string, action: CardAction): boolean {
    const isBusy = this.busy[id] !== undefined;
    if (this.#isStopped || isBusy || !hasCard(this.list, id)) {
      return false;
    }
    this.busy = { ...this.busy, [id]: action };
    this.notes = without(this.notes, id);
    this.isGone = false;
    return true;
  }

  #end(id: string, action: CardAction): void {
    const isOwnMark = this.busy[id] === action;
    if (isOwnMark) {
      this.busy = without(this.busy, id);
    }
  }

  // What an add starts is not waited for: the form is told of its end at once.
  #takeAdded(answer: ApiAnswer<ServiceCard>): void {
    if (answer.status === 'ok') {
      this.#putCard(answer.value);
      void this.check(answer.value.id);
    } else if (answer.status === 'failed') {
      void this.#readAgain();
    }
  }

  // A card that a reading took off the list meanwhile does not come back.
  #takeCard(card: ServiceCard): void {
    if (hasCard(this.list, card.id)) {
      this.#putCard(card);
    }
  }

  #putCard(card: ServiceCard): void {
    this.list = withCard(this.list, card);
    if (this.#isReading) {
      this.#isReadingOld = true;
    }
  }

  // Reads the ready list once more without a word on the screen. One reading is out at a time. An
  // answer older than what the page shows is dropped, and the list is read anew.
  async #readAgain(): Promise<void> {
    if (this.list.step !== 'ready') {
      return;
    }
    if (this.#isReading) {
      this.#isReadingOld = true;
      return;
    }
    this.#isReading = true;
    let answer = await this.#doors.list();
    while (this.#isReadingOld && !this.#isStopped) {
      this.#isReadingOld = false;
      answer = await this.#doors.list();
    }
    if (this.#isStopped) {
      return;
    }
    this.#isReading = false;
    if (answer.status === 'ok') {
      this.list = { step: 'ready', services: answer.value };
    }
  }
}

/** The model services as the page shows them. Nothing is asked before load(). */
export function createServices(doors: ServiceDoors): Services {
  return new ServicesState(doors);
}
