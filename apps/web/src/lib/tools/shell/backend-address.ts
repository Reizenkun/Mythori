import type { BackendAddress, ShellAnswer } from '../../types/shell.ts';
import { callShell } from './call.ts';

/** Longer than the shell's own 30 s wait for the backend's port, so the shell names it first. */
export const BACKEND_ADDRESS_LIMIT_MS = 40_000;

const COMMAND = 'backend_address';
const BAD_ANSWER = 'bad_answer';

const MIN_PORT = 1;
const MAX_PORT = 65_535;
// The shell's token: 32 random bytes in lower-case hex.
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

// No detail quotes the answer: it may hold the token.
const NOT_AN_OBJECT = "the shell's address is not an object";
const BAD_PORT = `the backend's port is not an integer from ${MIN_PORT} to ${MAX_PORT}`;
const BAD_TOKEN = 'the launch token is not 64 lower-case hexadecimal characters';

/** Asks the shell where the backend listens; an answer of any other shape fails as bad_answer. */
export async function backendAddress(): Promise<ShellAnswer<BackendAddress>> {
  const answer = await callShell(COMMAND, BACKEND_ADDRESS_LIMIT_MS);
  if (answer.status !== 'done') {
    return answer;
  }
  const address = addressOf(answer.value);
  if (typeof address === 'string') {
    return { status: 'failed', failure: { code: BAD_ANSWER, detail: address } };
  }
  return { status: 'done', value: address };
}

// The address, or the detail that says what is wrong with the answer.
function addressOf(value: unknown): BackendAddress | string {
  if (typeof value !== 'object' || value === null) {
    return NOT_AN_OBJECT;
  }
  const port = 'port' in value ? value.port : undefined;
  const token = 'token' in value ? value.token : undefined;
  if (!isPort(port)) {
    return BAD_PORT;
  }
  if (!isToken(token)) {
    return BAD_TOKEN;
  }
  return { port, token };
}

function isPort(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= MIN_PORT && value <= MAX_PORT
  );
}

function isToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value);
}
