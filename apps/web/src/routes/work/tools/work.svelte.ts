import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
import { createRereader } from '../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../lib/types/api.ts';
import type {
  EventsFollower,
  Rereader,
  ServerEvent,
  StreamState,
} from '../../../lib/types/events.ts';
import type { SnapshotState, Work, WorkDoors } from '../types/work.ts';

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

// An event with no id is a fleeting one, or one that may be stored or not: what it told may never
// come again, whatever its channel.
function asksReading(event: ServerEvent): boolean {
  return event.channel === WORK_CHANNEL || event.id === null;
}

class WorkState implements Work {
  snapshot = $state.raw<SnapshotState>({ step: 'loading' });
  stream = $state.raw<StreamState>({ status: 'connecting' });
  isReading = $state.raw(false);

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
    if (answer.status === 'ok') {
      this.#follower?.snapshotAt(answer.value.lastEventId);
    }
  }
}

/** The state of the work as the page shows it. Nothing is asked before start(). */
export function createWork(doors: WorkDoors): Work {
  return new WorkState(doors);
}
