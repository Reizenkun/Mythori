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
import { fieldsInUse, isOutcomeUnknown } from './answers.ts';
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

// The names of the services on the page that the newer list does not hold.
function namesMissing(list: ListState, newer: readonly ServiceCard[]): string[] {
  if (list.step !== 'ready') {
    return [];
  }
  const kept = new Set(newer.map(({ id }) => id));
  return list.services.filter(({ id }) => !kept.has(id)).map(({ name }) => name);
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
  if (isChanged(trouble)) {
    return { kind: 'changed' };
  }
  return { kind: 'trouble', action: 'check', trouble, isInDoubt: isOutcomeUnknown(trouble) };
}

function troubleNote(
  action: 'key' | 'remove',
  trouble: Trouble,
  earlier: CardNote | undefined,
): CardNote {
  // A refusal, or a call never sent, proves nothing about an earlier try of the same action that got
  // no answer: its doubt stays, beside the reason of the newest try.
  const isLeftInDoubt =
    earlier?.kind === 'trouble' && earlier.action === action && earlier.isInDoubt;
  const isInDoubt = isOutcomeUnknown(trouble) || isLeftInDoubt;
  return { kind: 'trouble', action, trouble, isInDoubt };
}

function noteAfterRemove(trouble: Trouble, earlier: CardNote | undefined): CardNote {
  // The backend found the service there and says why it stays: an earlier delete was not carried out.
  if (trouble.status === 'refused' && isConflict(trouble.refusal, IN_USE)) {
    return { kind: 'in_use', fields: fieldsInUse(trouble.refusal) };
  }
  return troubleNote('remove', trouble, earlier);
}

// Whether the backend may hold other services than the page shows. A call without an answer may
// have been carried out.
function isListInDoubt(trouble: Trouble): boolean {
  return isOutcomeUnknown(trouble) || isNotFound(trouble) || isChanged(trouble);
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
  // An add got no answer, and since then the list was not read well and no add was carried out.
  #isAddInDoubt = false;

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
    this.gone = [];
    const answer = await this.#doors.add(reading.draft);
    if (answer.status === 'ok') {
      this.#isAddInDoubt = false;
      this.#takeAdded(answer.value);
      return { kind: 'added' };
    }
    if (isOutcomeUnknown(answer)) {
      this.#isAddInDoubt = true;
      await this.#readAgain();
    }
    if (!this.#isStopped) {
      this.isAdding = false;
    }
    const isInDoubt = isOutcomeUnknown(answer) || this.#isAddInDoubt;
    return { kind: 'trouble', trouble: answer, isInDoubt };
  }

  check(id: string): Promise<void> {
    return this.#check(id, false);
  }

  async #check(id: string, isOwn: boolean): Promise<void> {
    const started = this.#begin(id, 'check', isOwn);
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
      this.#readIfStale();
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
    const earlier = this.notes[id];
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
      this.notes = { ...this.notes, [id]: troubleNote('key', answer, earlier) };
    }
    if (isGone || isOutcomeUnknown(answer)) {
      await this.#readAgain();
    }
    return 'failed';
  }

  async remove(id: string): Promise<void> {
    const earlier = this.notes[id];
    const started = this.#begin(id, 'remove');
    if (started === null) {
      return;
    }
    const answer = await this.#doors.remove(id);
    if (this.#isStopped) {
      return;
    }
    this.#end(id, 'remove');
    if (answer.status === 'ok') {
      this.#takeOff(id, started.name);
      this.#readIfStale();
      return;
    }
    const isGone = isNotFound(answer);
    if (isGone) {
      this.#takeOff(id, started.name);
    } else {
      this.notes = { ...this.notes, [id]: noteAfterRemove(answer, earlier) };
    }
    if (isGone || isOutcomeUnknown(answer)) {
      await this.#readAgain();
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
  #begin(id: string, action: CardAction, isOwn = false): ServiceCard | null {
    const card = cardOf(this.list, id);
    const isBusy = this.busy[id] !== undefined;
    if (this.#isStopped || isBusy || card === null) {
      return null;
    }
    this.busy = { ...this.busy, [id]: action };
    this.notes = without(this.notes, id);
    // Only a press empties the names of the gone: a check the program starts by itself would take a
    // line away before anyone read it.
    if (!isOwn) {
      this.gone = [];
    }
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
    this.#readIfStale();
    void this.#check(card.id, true);
  }

  // The check of the new key is not waited for: the card tells of it.
  #takeNewKey(id: string, card: ServiceCard): void {
    if (this.#isStopped) {
      return;
    }
    this.#end(id, 'key');
    this.#takeCard(card);
    this.#readIfStale();
    void this.#check(id, true);
  }

  // By the name the card had at the press.
  #takeOff(id: string, name: string): void {
    // A card that a reading took off meanwhile was told then: a service is told once.
    if (cardOf(this.list, id) === null) {
      return;
    }
    this.list = withoutCard(this.list, id);
    this.#reading.changed();
    this.gone = [...this.gone, name];
  }

  // An action that ended well shows the backend is there: a list that may be old is read again.
  #readIfStale(): void {
    if (this.stale !== null) {
      void this.#readAgain();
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
    // A service that a good reading no longer holds is told, whoever asked for the reading.
    this.gone = [...this.gone, ...namesMissing(this.list, answer.value)];
    this.list = { step: 'ready', services: answer.value };
    this.stale = null;
    // "See the list" points to this reading: what a later add says is about that add alone.
    this.#isAddInDoubt = false;
  }
}

/** The model services as the page shows them. Nothing is asked before load(). */
export function createServices(doors: ServiceDoors): Services {
  return new ServicesState(doors);
}
