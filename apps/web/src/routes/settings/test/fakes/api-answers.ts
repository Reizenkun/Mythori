import type { ApiAnswer, ApiFailure } from '../../../../lib/types/api.ts';
import type { Trouble } from '../../../../lib/types/trouble.ts';

export function ok<T>(value: T): ApiAnswer<T> {
  return { status: 'ok', value };
}

export function refused(
  httpStatus: number,
  code: string,
  details: Record<string, unknown> = {},
): Trouble {
  return { status: 'refused', refusal: { httpStatus, code, details } };
}

export function failed(failure: ApiFailure): Trouble {
  return { status: 'failed', failure };
}
