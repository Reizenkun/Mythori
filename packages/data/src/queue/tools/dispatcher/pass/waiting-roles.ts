import type { Run } from '../../../../runs/index.ts';
import type { PassSetup, Term } from '../../../types/dispatcher.ts';
import type { KindRegistry } from '../../../types/kinds.ts';
import { within } from '../waits.ts';
import { typeWord } from './type-word.ts';

/**
 * The model fields of the workspace that wait now, copied as they came. Throws what the provider
 * throws, when its answer does not come within the wait for the limits, and when the answer is not
 * a list of text: a late answer is dropped, and no message shows a value.
 */
export async function waitingFields(
  setup: PassSetup,
  workspaceId: string,
): Promise<ReadonlySet<string>> {
  // Read at the call: a setup changed while the answer is out does not change what is told.
  const { limitsWaitMs } = setup;
  // Taken once into one promise: a thenable that begins its work when it is awaited is begun once.
  const asked: Promise<unknown> = Promise.resolve(setup.waiting(workspaceId));
  const roles = `the waiting roles of workspace ${workspaceId}`;
  if (!(await within(asked, limitsWaitMs))) {
    throw new Error(`${roles} did not come within ${limitsWaitMs} ms`);
  }
  const answer = await asked;
  if (!Array.isArray(answer)) {
    throw new Error(`${roles} are not an array: ${typeWord(answer)}`);
  }
  const fields = new Set<string>();
  for (const item of answer) {
    if (typeof item !== 'string') {
      throw new Error(`${roles} hold an item that is not text: ${typeWord(item)}`);
    }
    fields.add(item);
  }
  return fields;
}

/** The kinds given that are registered and whose role does not wait; a kind with no role stays. */
export function withoutWaiting(
  registry: KindRegistry,
  kinds: readonly string[],
  waiting: ReadonlySet<string>,
): string[] {
  return kinds.filter((name) => {
    const kind = registry.kind(name);
    return kind !== undefined && (kind.role === undefined || !waiting.has(kind.role));
  });
}

/**
 * Reads the waiting fields of each run's workspace into the term, in the order given. A run whose
 * reading fails is told through onFailed and gets no entry. Answers whether the pass goes on: once
 * it does not, no further reading is made.
 */
export async function readWaiting(
  setup: PassSetup,
  term: Term,
  runs: readonly Run[],
  ask: { goesOn: () => boolean; onFailed: (run: Run, what: string, error: unknown) => void },
): Promise<boolean> {
  // Copied at the call: a caller that changes its list while a reading waits changes nothing here.
  for (const run of [...runs]) {
    try {
      term.waiting.set(run.id, await waitingFields(setup, run.workspaceId));
    } catch (error) {
      ask.onFailed(run, 'the roles that wait could not be read', error);
    }
    if (!ask.goesOn()) {
      return false;
    }
  }
  return true;
}
