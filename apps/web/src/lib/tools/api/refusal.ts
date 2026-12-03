import { z } from 'zod';
import type { Refusal } from '../../types/api.ts';

// The backend refuses with { error: { code, on?, issues? } }; packages/shared holds no schema of
// it, so this is a local copy.
const REFUSAL_BODY = z.object({
  error: z.object({
    code: z.string(),
    on: z.string().optional(),
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});

/** The refusal a body names, or null for any other body: it tells no more than the status. */
export function toRefusal(httpStatus: number, bodyText: string): Refusal | null {
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return null;
  }
  const parsed = REFUSAL_BODY.safeParse(body);
  if (!parsed.success) {
    return null;
  }
  return { httpStatus, ...parsed.data.error };
}
