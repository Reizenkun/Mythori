import type { LinesAnswer } from '@mythori/shared/types/project/projects-api.ts';
import { createRereader } from '../../../../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../../../../lib/types/api.ts';
import type {
  EventsFollower,
  Rereader,
  ServerEvent,
  StreamState,
} from '../../../../../../lib/types/events.ts';
import type { Trouble } from '../../../../../../lib/types/trouble.ts';
import type { LinesState, Scene, SceneDoors } from '../types/scene.ts';

/** How many lines the page shows at a time. */
export const LINES_SHOWN = 200;

// Every window begins at a whole number of windows, so "Previous" and "Next" meet no line twice.
function windowStart(position: number): number {
  return Math.floor(position / LINES_SHOWN) * LINES_SHOWN;
}

class SceneState implements Scene {
  lines = $state.raw<LinesState>({ step: 'loading' });
  stream = $state.raw<StreamState>({ status: 'connecting' });
  isReading = $state.raw(false);
  // Where the window that was asked for begins; null while the page does not move.
  #movingTo = $state.raw<number | null>(null);
  // Why the last move did not come through.
  #moveTrouble: Trouble | null = null;

  readonly #sceneId: string;
  readonly #doors: SceneDoors;
  readonly #linesReader: Rereader;
  // Aborts the readings that are out; aborted, it is also the mark of the stop.
  readonly #stopped = new AbortController();
  #follower: EventsFollower | null = null;

  constructor(sceneId: string, doors: SceneDoors) {
    this.#sceneId = sceneId;
    this.#doors = doors;
    this.#linesReader = createRereader(() => this.#readLines());
  }

  get isMoving(): boolean {
    return this.#movingTo !== null;
  }

  start(): void {
    if (this.#follower !== null || this.#stopped.signal.aborted) {
      return;
    }
    this.#follower = this.#doors.follow({
      onEvent: (event) => this.#take(event),
      onResync: () => {
        void this.#linesReader.ask();
      },
      onState: (state) => {
        if (!this.#stopped.signal.aborted) {
          this.stream = state;
        }
      },
    });
    void this.#linesReader.ask();
  }

  async show(position: number): Promise<Trouble | null> {
    const from = windowStart(position);
    const isThere = this.lines.step === 'shown' && this.lines.from === from;
    if (this.lines.step !== 'shown' || isThere || this.isMoving || this.#stopped.signal.aborted) {
      return null;
    }
    this.#movingTo = from;
    this.#moveTrouble = null;
    await this.#linesReader.ask();
    return this.#moveTrouble;
  }

  async reread(): Promise<void> {
    if (this.#follower !== null) {
      await this.#linesReader.ask();
    }
  }

  stop(): void {
    if (this.#stopped.signal.aborted) {
      return;
    }
    // First, so that the follower's word of its own stop changes nothing.
    this.#stopped.abort();
    this.#follower?.stop();
    this.#linesReader.stop();
  }

  #take(event: ServerEvent): void {
    if (event.type === 'lines.changed' && event.payload.sceneId === this.#sceneId) {
      void this.#linesReader.ask();
    }
  }

  // The window to read: the one asked for, else the one that is shown.
  #wanted(): number {
    return this.#movingTo ?? (this.lines.step === 'shown' ? this.lines.from : 0);
  }

  async #readLines(): Promise<void> {
    const from = this.#wanted();
    this.isReading = true;
    const answer = await this.#doors.lines({ from, to: from + LINES_SHOWN }, this.#stopped.signal);
    if (this.#stopped.signal.aborted) {
      return;
    }
    this.isReading = false;
    // Another window was asked for while this answer was on its way: its own reading follows.
    if (from === this.#wanted()) {
      this.#takeLines(from, answer);
    }
  }

  // A failed reading leaves the last good one on the screen.
  #takeLines(from: number, answer: ApiAnswer<LinesAnswer>): void {
    if (answer.status === 'ok') {
      this.lines = { step: 'shown', from, answer: answer.value, stale: null };
    } else if (this.isMoving) {
      this.#moveTrouble = answer;
    } else if (this.lines.step === 'shown') {
      this.lines = { ...this.lines, stale: answer };
    } else {
      this.lines = { step: 'failed', trouble: answer };
    }
    this.#movingTo = null;
  }
}

/** One scene of a project as its page shows it. Nothing is asked before start(). */
export function createScene(sceneId: string, doors: SceneDoors): Scene {
  return new SceneState(sceneId, doors);
}
