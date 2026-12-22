import { LOCATION_NOT_ASKED } from '@mythori/shared/contract/location.ts';
import type { EarlierChoice, LocationAnswer } from '@mythori/shared/types/location.ts';
import type { ApiAnswer } from '../../lib/types/api.ts';
import type { Setup, SetupDoors, SetupNote, SetupState, SetupTrouble } from '../types/setup.ts';

/** The wait between two reads while the folder opens. */
export const OPENING_STEP_MS = 500;
/** The longest the screen follows an opening before it says that it takes too long. */
export const OPENING_LIMIT_MS = 180_000;

const ASCII_BLANKS = ' \t\n\r\f\v';

/**
 * The text without the ASCII white space a paste brings along at its ends. Any other white space
 * stays, such as an ideographic space: a folder's name may begin or end in it.
 */
export function withoutAsciiBlanks(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && ASCII_BLANKS.includes(text.charAt(start))) {
    start += 1;
  }
  while (end > start && ASCII_BLANKS.includes(text.charAt(end - 1))) {
    end -= 1;
  }
  return text.slice(start, end);
}

/** Asks for the data folder until its database is ready. Nothing is asked before start(). */
export function createSetup(doors: SetupDoors): Setup {
  let state = $state.raw<SetupState>({ step: 'loading' });
  // Goes up with every start and stop: an answer that comes under another number is dropped.
  let run = 0;

  async function start(): Promise<void> {
    run += 1;
    state = { step: 'loading' };
    await readLocation(run);
  }

  async function readLocation(ownRun: number): Promise<void> {
    const answer = await doors.location();
    if (run === ownRun) {
      await take(ownRun, stateAfter(answer, null));
    }
  }

  async function choose(): Promise<void> {
    if (state.step !== 'asking' || state.isSending) {
      return;
    }
    const text = withoutAsciiBlanks(state.text);
    if (text === '') {
      return;
    }
    const ownRun = run;
    state = { step: 'asking', text, note: null, isSending: true };
    const answer = await doors.choose(text);
    if (run !== ownRun) {
      return;
    }
    if (!isNotAsked(answer)) {
      await take(ownRun, stateAfter(answer, text));
      return;
    }
    const read = await doors.location();
    if (run === ownRun) {
      await take(ownRun, afterNotTaken(read, text));
    }
  }

  async function take(ownRun: number, next: SetupState): Promise<void> {
    state = next;
    if (next.step === 'opening') {
      await followOpening(ownRun);
    }
  }

  async function followOpening(ownRun: number): Promise<void> {
    const deadline = doors.now() + OPENING_LIMIT_MS;
    while (state.step === 'opening') {
      await doors.wait(OPENING_STEP_MS);
      if (run !== ownRun) {
        return;
      }
      const answer = await doors.location();
      if (run !== ownRun) {
        return;
      }
      const next = stateAfter(answer, null);
      const isLate = next.step === 'opening' && doors.now() >= deadline;
      state = isLate ? { step: 'slow', folder: next.folder } : next;
    }
  }

  return {
    get state() {
      return state;
    },
    start,
    edit: (text) => {
      if (state.step === 'asking' && !state.isSending) {
        state = { ...state, text };
      }
    },
    choose,
    stop: () => {
      run += 1;
    },
  };
}

// The database began to open, or another choice is being checked, since the screen last read.
function isNotAsked(answer: ApiAnswer<LocationAnswer>): boolean {
  return answer.status === 'refused' && answer.refusal.code === LOCATION_NOT_ASKED;
}

// Where the folder stands after a choice that was not taken: only an opening, begun or done, may
// take what the user typed off the screen.
function afterNotTaken(answer: ApiAnswer<LocationAnswer>, text: string): SetupState {
  if (answer.status !== 'ok') {
    return stateAfter(answer, text);
  }
  const location = answer.value;
  if (location.state === 'needed' || location.state === 'failed') {
    return asking(text, { kind: 'not_taken' });
  }
  return stateOf(location);
}

// sentText is the folder a choice sent, null for a read. A send that ends without an opening is
// asked for again with what the user typed; a read that ends so leaves nothing to ask for.
function stateAfter(answer: ApiAnswer<LocationAnswer>, sentText: string | null): SetupState {
  if (answer.status === 'ok') {
    return stateOf(answer.value);
  }
  const end: SetupTrouble =
    answer.status === 'failed'
      ? { kind: 'failure', failure: answer.failure }
      : { kind: 'refused', refusal: answer.refusal };
  return sentText === null ? stuck(end) : asking(sentText, end);
}

function stateOf(location: LocationAnswer): SetupState {
  switch (location.state) {
    case 'ready':
      return { step: 'ready' };
    case 'opening':
      return { step: 'opening', folder: location.folder };
    case 'failed': {
      const { folder, reason } = location;
      return asking(folder, { kind: 'open_failed', folder, reason });
    }
    case 'needed':
      return asking(location.suggested, noteOf(location.earlier));
  }
}

function noteOf(earlier: EarlierChoice | null): SetupNote | null {
  if (earlier === null) {
    return null;
  }
  if (earlier.problem === 'folder_missing') {
    return { kind: 'earlier_missing', folder: earlier.folder };
  }
  return { kind: 'earlier_unreadable', reason: earlier.reason };
}

function asking(text: string, note: SetupNote | null): SetupState {
  return { step: 'asking', text, note, isSending: false };
}

function stuck(trouble: SetupTrouble): SetupState {
  return { step: 'stuck', trouble };
}
