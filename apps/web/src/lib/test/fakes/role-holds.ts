import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { RoleHoldView } from '@mythori/shared/types/runs.ts';

/** Since when a hold waits that names no time: five past noon on 20 December, wherever a test runs. */
export const SINCE = new Date(2026, 11, 20, 12, 5).getTime();

/** A model of this field that waits for this reason. */
export function holdOf(
  field: ModelField,
  reason: string,
  more: Partial<RoleHoldView> = {},
): RoleHoldView {
  return { field, reason, detail: null, since: SINCE, retryAt: SINCE + 10_000, ...more };
}
