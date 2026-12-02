import type { InvalidRequestBody, InvalidRequestIssue } from '../types/invalid-request.ts';

export function invalidRequestBody(on: string, issues: InvalidRequestIssue[]): InvalidRequestBody {
  return { error: { code: 'request.invalid', on, issues } };
}
