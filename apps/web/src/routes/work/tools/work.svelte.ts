import { RUN_NONE } from '@mythori/shared/contract/run-api.ts';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import type {
  RunAction,
  RunSnapshot,
  RunState,
  RunStateAnswer,
} from '@mythori/shared/types/runs.ts';
import { createRereader } from '../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../lib/types/api.ts';
import type {
  EventsFollower,
  Rereader,
  ServerEvent,
  StreamState,
} from '../../../lib/types/events.ts';
import type { ControlNote, SnapshotState, Work, WorkDoors } from '../types/work.ts';

// A failed reading leaves the last good one on the screen.
function afterReading(before: SnapshotState, answer: ApiAnswer<RunSnapshot>): SnapshotState {
  if (answer.status === 'ok') {
    return { step: 'shown', snapshot: answer.value, stale: null };
  }
  if (before.step === 'shown') {
    return { ...before, stale: answer };
  }
  return { step: 'failed', trouble: answer };
}

function afterCommand(action: RunAction, answer: ApiAnswer<RunStateAnswer>): ControlNote {
  if (answer.status === 'ok') {
    return { kind: 'received' };
  }
  const hadNoRun =
    answer.status === 'refused' &&
    answer.refusal.httpStatus === 409 &&
    answer.refusal.code === RUN_NONE;
  return hadNoRun ? { kind: 'no_run' } : { kind: 'trouble', action, trouble: answer };
}

function isLive(state: RunState | null): boolean {
  return state === 'running' || state === 'paused' || state === 'stopping';
}

// The run is in the state that the command asks for.
function isReached(action: RunAction, state: RunState | null): boolean {
  switch (action) {
    case 'start':
      return isLive(state);
    case 'pause':
      return state === 'paused';
    case 'resume':
      return state === 'running';
    case 'stop':
      return state === 'stopping' || state === 'ended';
    default:
      return action satisfies never;
  }
}

// What is left of the note beside what is shown now. Only a good reading takes it away: a state
// that is out of date says nothing of the command.
function settled(note: ControlNote, shown: SnapshotState): ControlNote | null {
  if (shown.step !== 'shown' || shown.stale !== null) {
    return note;
  }
  const state = shown.snapshot.run?.state ?? null;
  switch (note.kind) {
    case 'received':
      return null;
    case 'no_run':
      return isLive(state) ? null : note;
    case 'trouble':
      return isReached(note.action, state) ? null : note;
    default:
      return note satisfies never;
  }
}

// An event with no id is a fleeting one, or one that may be stored or not: what it told may never
// come again, whatever its channel.
function asksReading(event: ServerEvent): boolean {
  return event.channel === WORK_CHANNEL || event.id === null;
}

class WorkState implements Work {
  snapshot = $state.raw<SnapshotState>({ step: 'loading' });
  stream = $state.raw<StreamState>({ status: 'connecting' });
  isReading = $state.raw(false);
  sending = $state.raw<RunAction | null>(null);
  note = $state.raw<ControlNote | null>(null);

  readonly #doors: WorkDoors;
  readonly #rereader: Rereader;
  // Aborts the reading that is out; aborted, it is also the mark of the stop.
  readonly #stopped = new AbortController();
  #follower: EventsFollower | null = null;

  constructor(doors: WorkDoors) {
    this.#doors = doors;
    this.#rereader = createRereader(() => this.#read());
  }

  start(): void {
    if (this.#follower !== null || this.#stopped.signal.aborted) {
      return;
    }
    this.#follower = this.#doors.follow({
      onEvent: (event) => {
        if (asksReading(event)) {
          void this.#rereader.ask();
        }
      },
      onResync: () => {
        void this.#rereader.ask();
      },
      onState: (state) => {
        if (!this.#stopped.signal.aborted) {
          this.stream = state;
        }
      },
    });
    void this.#rereader.ask();
  }

  async act(action: RunAction): Promise<void> {
    const isOff = this.#follower === null || this.#stopped.signal.aborted;
    if (isOff || this.sending !== null) {
      return;
    }
    this.sending = action;
    this.note = null;
    const answer = await this.#doors.act(action);
    if (this.#stopped.signal.aborted) {
      return;
    }
    await this.#rereader.ask();
    if (this.#stopped.signal.aborted) {
      return;
    }
    // Told together with the state that the reading brought, and judged against it.
    this.note = settled(afterCommand(action, answer), this.snapshot);
    this.sending = null;
  }

  async reread(): Promise<void> {
    if (this.#follower !== null) {
      await this.#rereader.ask();
    }
  }

  stop(): void {
    if (this.#stopped.signal.aborted) {
      return;
    }
    // First, so that the follower's word of its own stop changes nothing.
    this.#stopped.abort();
    this.#follower?.stop();
    this.#rereader.stop();
  }

  async #read(): Promise<void> {
    this.isReading = true;
    const answer = await this.#doors.snapshot(this.#stopped.signal);
    if (this.#stopped.signal.aborted) {
      return;
    }
    this.isReading = false;
    this.snapshot = afterReading(this.snapshot, answer);
    // A good reading can settle what the last command left to say; a note that went does not come
    // back.
    if (this.note !== null) {
      this.note = settled(this.note, this.snapshot);
    }
    if (answer.status === 'ok') {
      this.#follower?.snapshotAt(answer.value.lastEventId);
    }
  }
}

/** The state of the work as the page shows it. Nothing is asked before start(). */
export function createWork(doors: WorkDoors): Work {
  return new WorkState(doors);
}
