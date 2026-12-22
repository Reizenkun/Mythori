import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { PassSetup, RoleOnTrial, RoleWait } from '../../../types/dispatcher.ts';
import type { KindRegistry } from '../../../types/kinds.ts';
import { within } from '../waits.ts';
import { typeWord } from './type-word.ts';

// The names a provider may give. A set: a name every object has, as 'constructor', is in none.
const FIELDS: ReadonlySet<string> = new Set(modelField.options);

/**
 * How many jobs of a role on trial are left out of a claim at most, the newest of its list: each
 * is a value of the claim's statement. A job beyond them can try the role before its turn.
 */
export const ASIDE_LIMIT = 1_000;

function isModelField(text: string): text is ModelField {
  return FIELDS.has(text);
}

/**
 * One item of the provider's answer, checked and copied. Throws when it is not of the type a
 * provider gives; the message begins with the words given and names the kind of the value only.
 */
function checkedWait(item: unknown, roles: string): RoleWait {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    throw new Error(`${roles} hold an item that is not an object: ${typeWord(item)}`);
  }
  const { field, isWaiting, failedJobIds }: Partial<Record<keyof RoleWait, unknown>> = item;
  if (typeof field !== 'string') {
    throw new Error(`${roles} hold a field that is not text: ${typeWord(field)}`);
  }
  if (!isModelField(field)) {
    throw new Error(`${roles} hold text that names no model field`);
  }
  if (typeof isWaiting !== 'boolean') {
    throw new Error(`${roles} hold an isWaiting that is not a boolean: ${typeWord(isWaiting)}`);
  }
  if (!Array.isArray(failedJobIds)) {
    throw new Error(`${roles} hold failedJobIds that are not an array: ${typeWord(failedJobIds)}`);
  }
  const ids: number[] = [];
  for (const id of failedJobIds) {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new Error(`${roles} hold a job id that is not a whole number over 0: ${typeWord(id)}`);
    }
    ids.push(id);
  }
  return { field, isWaiting, failedJobIds: ids };
}

/**
 * The holds of the workspace's roles as they are now, copied as they came. Throws what the provider
 * throws, when its answer does not come within the wait for the limits, and when the answer is not
 * a list of holds: a late answer is dropped, and no message shows a value.
 */
export async function readWaits(setup: PassSetup, workspaceId: string): Promise<RoleWait[]> {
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
  return Array.from(answer, (item: unknown) => checkedWait(item, roles));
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
 * Those of the kinds given that may be claimed for the workspace now, the registered ones whose
 * role does not wait, and the roles on trial. The holds are read anew at every call and nothing of
 * them is kept. When none of the kinds given has a role nothing is read. Throws what readWaits
 * throws.
 */
export async function openRoles(
  setup: PassSetup,
  workspaceId: string,
  kinds: readonly string[],
): Promise<{ kinds: string[]; trials: RoleOnTrial[] }> {
  const { registry } = setup;
  // Copied at the call: a caller that changes its list while the reading waits changes nothing here.
  const asked = [...kinds];
  const hasRole = asked.some((name) => registry.kind(name)?.role !== undefined);
  const waits = hasRole ? await readWaits(setup, workspaceId) : [];
  const waiting = new Set(waits.filter((wait) => wait.isWaiting).map((wait) => wait.field));
  const trials = waits
    .filter((wait) => !wait.isWaiting)
    .map(({ field, failedJobIds }) => ({ field, jobIds: failedJobIds.slice(-ASIDE_LIMIT) }));
  return { kinds: withoutWaiting(registry, asked, waiting), trials };
}

/** The kinds of openRoles alone. */
export async function openKinds(
  setup: PassSetup,
  workspaceId: string,
  kinds: readonly string[],
): Promise<string[]> {
  return (await openRoles(setup, workspaceId, kinds)).kinds;
}
