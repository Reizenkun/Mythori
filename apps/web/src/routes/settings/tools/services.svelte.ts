import type { ApiAnswer, Refusal } from '../../../lib/types/api.ts';
import type { Trouble } from '../../../lib/types/trouble.ts';
import type { QuietReading } from '../types/quiet-reading.ts';
import type {
  AddOutcome,
  CardAction,
  CardNote,
  DraftText,
  KeyOutcome,
  ListState,
  ServiceCard,
  ServiceDoors,
  Services,
} from '../types/services.ts';
import { fieldsInUse } from './answers.ts';
import { createQuietReading } from './quiet-reading.ts';
import { readDraft, readKey } from './service-draft.ts';

const NOT_FOUND = 404;
const CONFLICT = 409;
const CHANGED = 'service.changed';
const IN_USE = 'service.in_use';

function afterLoad(answer: ApiAnswer<ServiceCard[]>): ListState {
  if (answer.status === 'ok') {
    return { step: 'ready', services: answer.value };
  }
  return { step: 'failed', trouble: answer };
}

function cardOf(list: ListState, id: string): ServiceCard | null {
  if (list.step !== 'ready') {
    return null;
  }
  return list.services.find((service) => service.id === id) ?? null;
}

// The card takes the place of the card of its id; a card of a new id comes last.
function withCard(list: ListState, card: ServiceCard): ListState {
  if (list.step !== 'ready') {
    return list;
  }
  if (cardOf(list, card.id) === null) {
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
  return trouble.status === 'refused' && isConflict(trouble.refusal, CHANGED);
}

function isConflict({ httpStatus, code }: Refusal, expected: string): boolean {
  return httpStatus === CONFLICT && code === expected;
}

function noteAfterCheck(trouble: Trouble): CardNote {
  return isChanged(trouble) ? { kind: 'changed' } : { kind: 'trouble', action: 'check', trouble };
}

function noteAfterRemove(trouble: Trouble): CardNote {
  if (trouble.status === 'refused' && isConflict(trouble.refusal, IN_USE)) {
    return { kind: 'in_use', fields: fieldsInUse(trouble.refusal) };
  }
  return { kind: 'trouble', action: 'remove', trouble };
}

// Whether the backend may hold other services than the page shows. A call without an answer may
// have been carried out.
function isListInDoubt(trouble: Trouble): boolean {
  return trouble.status === 'failed' || isNotFound(trouble) || isChanged(trouble);
}

// Whether the request may have reached the backend, so that the service may have been added.
function isAddInDoubt(trouble: Trouble): boolean {
  if (trouble.status === 'refused') {
    return false;
  }
  const { failure } = trouble;
  switch (failure.kind) {
    case 'no_backend':
      return false;
    // A path or a body that cannot be sent ends the call before anything is asked.
    case 'invalid_call':
      return failure.part === 'answer';
    case 'unreachable':
    case 'timeout':
    case 'aborted':
    case 'unreadable':
      return true;
    default:
      return failure satisfies never;
  }
}

class ServicesState implements Services {
  list = $state.raw<ListState>({ step: 'loading' });
  busy = $state.raw<Readonly<Record<string, CardAction>>>({});
  notes = $state.raw<Readonly<Record<string, CardNote>>>({});
  isAdding = $state.raw(false);
  gone = $state.raw<readonly string[]>([]);
  stale = $state.raw<Trouble | null>(null);
  isReading = $state.raw(false);

  readonly #doors: ServiceDoors;
  readonly #reading: QuietReading;
  #isLoading = false;
  #isStopped = false;

  constructor(doors: ServiceDoors) {
    this.#doors = doors;
    this.#reading = createQuietReading(
      () => doors.list(),
      (answer) => this.#takeList(answer),
    );
  }

  async load(): Promise<void> {
    const isReady = this.list.step === 'ready';
    if (isReady || this.#isLoading || this.#isStopped) {
      return;
    }
    this.#isLoading = true;
    this.list = { step: 'loading' };
    this.gone = [];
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
    if (answer.status === 'ok') {
      this.#takeAdded(answer.value);
      return { kind: 'added' };
    }
    const isInDoubt = isAddInDoubt(answer);
    if (isInDoubt) {
      await this.#readAgain();
    }
    if (!this.#isStopped) {
      this.isAdding = false;
    }
    return { kind: 'trouble', trouble: answer, isInDoubt };
  }

  async check(id: string): Promise<void> {
    const started = this.#begin(id, 'check');
    if (started === null) {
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
      this.#takeOff(id, started.name);
    } else {
      this.notes = { ...this.notes, [id]: noteAfterCheck(answer) };
    }
    if (isListInDoubt(answer)) {
      await this.#readAgain();
    }
  }

  async replaceKey(id: string, key: string): Promise<KeyOutcome> {
    const card = cardOf(this.list, id);
    if (card === null) {
      return 'busy';
    }
    const reading = readKey(card, key);
    if (reading.kind === 'faulty') {
      return reading.fault;
    }
    if (this.#begin(id, 'key') === null) {
      return 'busy';
    }
    const answer = await this.#doors.replaceKey(id, reading.update);
    if (answer.status === 'ok') {
      this.#takeNewKey(id, answer.value);
      return 'saved';
    }
    if (this.#isStopped) {
      return 'failed';
    }
    this.#end(id, 'key');
    const isGone = isNotFound(answer);
    if (isGone) {
      this.#takeOff(id, card.name);
    } else {
      this.notes = { ...this.notes, [id]: { kind: 'trouble', action: 'key', trouble: answer } };
    }
    if (isGone || answer.status === 'failed') {
      await this.#readAgain();
    }
    return 'failed';
  }

  async remove(id: string): Promise<void> {
    const started = this.#begin(id, 'remove');
    if (started === null) {
      return;
    }
    const answer = await this.#doors.remove(id);
    if (this.#isStopped) {
      return;
    }
    this.#end(id, 'remove');
    if (answer.status === 'ok' || isNotFound(answer)) {
      this.#takeOff(id, started.name);
      return;
    }
    this.notes = { ...this.notes, [id]: noteAfterRemove(answer) };
    if (answer.status === 'failed') {
      await this.#readAgain();
      this.#tellRemoved(id, started.name);
    }
  }

  async reread(): Promise<void> {
    if (this.isReading) {
      return;
    }
    await this.#readAgain();
  }

  stop(): void {
    this.#isStopped = true;
    this.#reading.stop();
    this.isReading = false;
  }

  // Marks the card as busy and gives it as it stands; null when no action may start on it.
  #begin(id: string, action: CardAction): ServiceCard | null {
    const card = cardOf(this.list, id);
    const isBusy = this.busy[id] !== undefined;
    if (this.#isStopped || isBusy || card === null) {
      return null;
    }
    this.busy = { ...this.busy, [id]: action };
    this.notes = without(this.notes, id);
    this.gone = [];
    return card;
  }

  #end(id: string, action: CardAction): void {
    const isOwnMark = this.busy[id] === action;
    if (isOwnMark) {
      this.busy = without(this.busy, id);
    }
  }

  // The check of the new card is not waited for: the card tells of it.
  #takeAdded(card: ServiceCard): void {
    if (this.#isStopped) {
      return;
    }
    this.#putCard(card);
    this.isAdding = false;
    void this.check(card.id);
  }

  // The check of the new key is not waited for: the card tells of it.
  #takeNewKey(id: string, card: ServiceCard): void {
    if (this.#isStopped) {
      return;
    }
    this.#end(id, 'key');
    this.#takeCard(card);
    void this.check(id);
  }

  // By the name the card had at the press: a reading may have taken it off meanwhile.
  #takeOff(id: string, name: string): void {
    this.list = withoutCard(this.list, id);
    this.#reading.changed();
    this.gone = [...this.gone, name];
  }

  // A delete that got no answer may have been carried out: then the list no longer has the card.
  #tellRemoved(id: string, name: string): void {
    if (!this.#isStopped && cardOf(this.list, id) === null) {
      this.gone = [...this.gone, name];
    }
  }

  // A card that a reading took off the list meanwhile does not come back.
  #takeCard(card: ServiceCard): void {
    if (cardOf(this.list, card.id) !== null) {
      this.#putCard(card);
    }
  }

  #putCard(card: ServiceCard): void {
    this.list = withCard(this.list, card);
    this.#reading.changed();
  }

  // Reads the ready list once more behind the cards.
  async #readAgain(): Promise<void> {
    if (this.list.step !== 'ready' || this.#isStopped) {
      return;
    }
    this.isReading = true;
    await this.#reading.ask();
  }

  #takeList(answer: ApiAnswer<ServiceCard[]>): void {
    this.isReading = false;
    if (answer.status !== 'ok') {
      this.stale = answer;
      return;
    }
    this.list = { step: 'ready', services: answer.value };
    this.stale = null;
  }
}

/** The model services as the page shows them. Nothing is asked before load(). */
export function createServices(doors: ServiceDoors): Services {
  return new ServicesState(doors);
}
