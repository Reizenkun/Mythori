import type { BackendPhase, BackendState, ShellAnswer } from '../../types/shell.ts';
import { callShell, isShellFailure } from './call.ts';

/** Longer than the 25 s the shell itself waits for a change, so an unchanged state still arrives. */
export const BACKEND_STATE_LIMIT_MS = 35_000;

const COMMAND = 'backend_state';
const BAD_ANSWER = 'bad_answer';

const PHASES: readonly BackendPhase[] = ['starting', 'running', 'stopping', 'stopped'];

// No detail quotes the answer, whatever it holds.
const NOT_AN_OBJECT = "the shell's state of the backend is not an object";
const BAD_REVISION = "the state's revision is not a whole number of 0 or more";
const BAD_PHASE = `the state's phase is not one of ${PHASES.join(', ')}`;
const BAD_FAILURE = "the state's failure is neither null nor a code with a detail";

/**
 * Asks the shell for the backend's state. With `after`, a revision an earlier answer gave, the
 * shell answers once the state has another one, or with the same state when its own wait ends; with
 * null it answers at once. An answer of any other shape fails as bad_answer.
 */
export async function backendState(after: number | null): Promise<ShellAnswer<BackendState>> {
  const answer = await callShell(COMMAND, BACKEND_STATE_LIMIT_MS, { after });
  if (answer.status !== 'done') {
    return answer;
  }
  const state = stateOf(answer.value);
  if (typeof state === 'string') {
    return { status: 'failed', failure: { code: BAD_ANSWER, detail: state } };
  }
  return { status: 'done', value: state };
}

// The state, or the detail that says what is wrong with the answer.
function stateOf(value: unknown): BackendState | string {
  if (typeof value !== 'object' || value === null) {
    return NOT_AN_OBJECT;
  }
  const revision = 'revision' in value ? value.revision : undefined;
  const phase = 'phase' in value ? value.phase : undefined;
  const failure = 'failure' in value ? value.failure : undefined;
  if (!isRevision(revision)) {
    return BAD_REVISION;
  }
  if (!isPhase(phase)) {
    return BAD_PHASE;
  }
  if (failure === null) {
    return { revision, phase, failure };
  }
  if (!isShellFailure(failure)) {
    return BAD_FAILURE;
  }
  return { revision, phase, failure: { code: failure.code, detail: failure.detail } };
}

function isRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isPhase(value: unknown): value is BackendPhase {
  return PHASES.some((phase) => phase === value);
}
