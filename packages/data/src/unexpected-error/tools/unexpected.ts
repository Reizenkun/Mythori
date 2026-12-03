import {
  ElysiaCustomStatusResponse,
  InvalidCookieSignature,
  InvalidFileType,
  NotFoundError,
  ParseError,
  ValidationError,
} from 'elysia';

// What Elysia answers itself, each with its own status. Told apart by class, never by `code`:
// Elysia takes any error's own `code` field as its code, so a foreign error carrying
// `code: 'NOT_FOUND'` would pass for Elysia's and answer with Elysia's status and its text.
const ANSWERED_BY_ELYSIA = [
  ElysiaCustomStatusResponse,
  ValidationError,
  NotFoundError,
  ParseError,
  InvalidCookieSignature,
  InvalidFileType,
];

/** False for what Elysia itself answers: a thrown status(), a request that fails its schema,
 *  an unknown path, an unreadable body, a bad cookie signature, a wrong file type. */
export function isUnexpected(error: unknown): boolean {
  for (const answered of ANSWERED_BY_ELYSIA) {
    if (error instanceof answered) {
      return false;
    }
  }
  return true;
}
