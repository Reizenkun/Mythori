import { z } from 'zod';
import type { Refusal } from '../../types/api.ts';

// The backend refuses with { error: { code, on?, issues?, … } }; packages/shared holds no schema
// of it, so this is a local copy. The error is read loosely: a refusal may carry more, such as the
// fields a service is still used in.
const REFUSAL_BODY = z.object({
  error: z.looseObject({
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
  // The rest goes to details, not beside the code: a property named httpStatus would replace the
  // answer's status.
  const { code, on, issues, ...details } = parsed.data.error;
  const refusal: Refusal = { httpStatus, code, details };
  if (on !== undefined) {
    refusal.on = on;
  }
  if (issues !== undefined) {
    refusal.issues = issues;
  }
  return refusal;
}
