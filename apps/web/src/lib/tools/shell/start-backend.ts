import type { ShellAnswer } from '../../types/shell.ts';
import { callShell } from './call.ts';

/** The command only begins a start and returns; the state tells how the start goes. */
export const START_BACKEND_LIMIT_MS = 10_000;

const COMMAND = 'start_backend';
const BAD_ANSWER = 'bad_answer';
const NOT_NULL = 'the shell answered start_backend with something else than null';

/** Asks the shell to start the backend again; a refusal passes on with its code. */
export async function startBackend(): Promise<ShellAnswer<null>> {
  const answer = await callShell(COMMAND, START_BACKEND_LIMIT_MS);
  if (answer.status !== 'done') {
    return answer;
  }
  if (answer.value !== null) {
    return { status: 'failed', failure: { code: BAD_ANSWER, detail: NOT_NULL } };
  }
  return { status: 'done', value: null };
}
