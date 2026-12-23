import { TRANSLATION_IN_PROGRESS } from '@mythori/shared/contract/projects-api.ts';
import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
import { createRereader } from '../../../../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../../../../lib/types/api.ts';
import type { Rereader } from '../../../../../../lib/types/events.ts';
import type { Trouble } from '../../../../../../lib/types/trouble.ts';
import type {
  Standstill,
  Translation,
  TranslationCommand,
  TranslationDoors,
  TranslationNote,
  TranslationState,
} from '../types/translation.ts';

type Shown = Extract<TranslationState, { step: 'shown' }>;

/** The field of the model that translates the scenes. */
export const TRANSLATOR_FIELD = 'junior';

/** The job is in the queue or at work. */
export function isActive(job: SceneJob | null): boolean {
  return job?.status === 'queued' || job?.status === 'running';
}

/** Why nothing takes this job from the queue; null when nothing stands in its way. */
export function standstillOf(job: SceneJob, { run, holds }: RunSnapshot): Standstill | null {
  if (job.status !== 'queued') {
    return null;
  }
  const state = run?.state ?? null;
  if (state !== 'running') {
    return { kind: 'run', state };
  }
  const hold = holds.find(({ field }) => field === TRANSLATOR_FIELD);
  return hold === undefined ? null : { kind: 'hold', hold };
}

// A failed reading leaves the last good one on the screen.
function afterTrouble(before: TranslationState, trouble: Trouble): TranslationState {
  return before.step === 'shown' ? { ...before, stale: trouble } : { step: 'failed', trouble };
}

function noteOf(command: TranslationCommand, answer: ApiAnswer<unknown>): TranslationNote | null {
  if (answer.status === 'ok') {
    return null;
  }
  const isInProgress =
    answer.status === 'refused' && answer.refusal.code === TRANSLATION_IN_PROGRESS;
  return isInProgress ? { kind: 'in_progress' } : { kind: 'trouble', command, trouble: answer };
}

// What the command asks for is there, whoever brought it about.
function isDone(command: TranslationCommand, { job, run }: Shown): boolean {
  switch (command) {
    case 'translate':
      return isActive(job);
    case 'cancel':
      return !isActive(job);
    case 'start_run':
      return run.run !== null && run.run.state !== 'ended';
    default:
      return command satisfies never;
  }
}

// What is left of the note beside what is shown now. Only a good reading takes it away: a state
// that is out of date says nothing of the command.
function settled(note: TranslationNote | null, shown: TranslationState): TranslationNote | null {
  if (note === null || shown.step !== 'shown' || shown.stale !== null) {
    return note;
  }
  if (note.kind === 'in_progress') {
    return isActive(shown.job) ? note : null;
  }
  return isDone(note.command, shown) ? null : note;
}

class TranslationProgress implements Translation {
  state = $state.raw<TranslationState>({ step: 'loading' });
  isReading = $state.raw(false);
  sending = $state.raw<TranslationCommand | null>(null);
  note = $state.raw<TranslationNote | null>(null);

  readonly #doors: TranslationDoors;
  readonly #rereader: Rereader;
  // Aborts the reading that is out; aborted, it is also the mark of the stop.
  readonly #stopped = new AbortController();

  constructor(doors: TranslationDoors) {
    this.#doors = doors;
    this.#rereader = createRereader(() => this.#read());
  }

  async translate(language: string): Promise<void> {
    if (this.state.step !== 'shown' || !isActive(this.state.job)) {
      await this.#send('translate', () => this.#doors.translate(language));
    }
  }

  async startRun(): Promise<void> {
    await this.#send('start_run', () => this.#doors.startRun());
  }

  async cancel(): Promise<void> {
    if (this.state.step === 'shown' && isActive(this.state.job)) {
      await this.#send('cancel', () => this.#doors.cancel());
    }
  }

  async reread(): Promise<void> {
    await this.#rereader.ask();
  }

  stop(): void {
    this.#stopped.abort();
    this.#rereader.stop();
  }

  async #send(command: TranslationCommand, send: () => Promise<ApiAnswer<unknown>>): Promise<void> {
    if (this.sending !== null || this.#stopped.signal.aborted) {
      return;
    }
    this.sending = command;
    this.note = null;
    const answer = await send();
    // After a stop it asks nothing and resolves at once.
    await this.#rereader.ask();
    if (this.#stopped.signal.aborted) {
      return;
    }
    // Told together with the state that the reading brought, and judged against it.
    this.note = settled(noteOf(command, answer), this.state);
    this.sending = null;
  }

  async #read(): Promise<void> {
    this.isReading = true;
    const { signal } = this.#stopped;
    const [job, run] = await Promise.all([
      this.#doors.translation(signal),
      this.#doors.run(signal),
    ]);
    if (signal.aborted) {
      return;
    }
    this.isReading = false;
    if (job.status !== 'ok') {
      this.state = afterTrouble(this.state, job);
    } else if (run.status !== 'ok') {
      this.state = afterTrouble(this.state, run);
    } else {
      this.state = { step: 'shown', job: job.value.job, run: run.value, stale: null };
    }
    this.note = settled(this.note, this.state);
  }
}

/** The translation of one scene as its page shows it. Nothing is asked before reread(). */
export function createTranslation(doors: TranslationDoors): Translation {
  return new TranslationProgress(doors);
}
