import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { PassSetup } from '../../../types/dispatcher.ts';
import type { KindRegistry } from '../../../types/kinds.ts';
import { within } from '../waits.ts';
import { typeWord } from './type-word.ts';

// The names a provider may give. A set: a name every object has, as 'constructor', is in none.
const FIELDS: ReadonlySet<string> = new Set(modelField.options);

function isModelField(text: string): text is ModelField {
  return FIELDS.has(text);
}

/**
 * The model fields of the workspace that wait now, copied as they came. Throws what the provider
 * throws, when its answer does not come within the wait for the limits, and when the answer is not
 * a list of names of model fields: a late answer is dropped, and no message shows a value.
 */
export async function waitingFields(
  setup: PassSetup,
  workspaceId: string,
): Promise<ReadonlySet<ModelField>> {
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
  const fields = new Set<ModelField>();
  for (const item of answer) {
    if (typeof item !== 'string') {
      throw new Error(`${roles} hold an item that is not text: ${typeWord(item)}`);
    }
    if (!isModelField(item)) {
      throw new Error(`${roles} hold text that names no model field`);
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
 * Those of the kinds given that may be claimed for the workspace now: the registered ones whose
 * role does not wait. The waiting fields are read anew at every call and nothing of them is kept.
 * When none of the kinds given has a role nothing is read. Throws what waitingFields throws.
 */
export async function openKinds(
  setup: PassSetup,
  workspaceId: string,
  kinds: readonly string[],
): Promise<string[]> {
  const { registry } = setup;
  // Copied at the call: a caller that changes its list while the reading waits changes nothing here.
  const asked = [...kinds];
  const hasRole = asked.some((name) => registry.kind(name)?.role !== undefined);
  const waiting = hasRole ? await waitingFields(setup, workspaceId) : new Set<ModelField>();
  return withoutWaiting(registry, asked, waiting);
}
