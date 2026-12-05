import {
  ElysiaCustomStatusResponse,
  InternalServerError,
  InvalidCookieSignature,
  InvalidFileType,
  NotFoundError,
  ParseError,
  t,
  ValidationError,
} from 'elysia';
import { describe, expect, test } from 'vitest';
import { isUnexpected } from '../../tools/unexpected.ts';

describe('isUnexpected', () => {
  test.each([
    ['a thrown status()', new ElysiaCustomStatusResponse(418, 'teapot')],
    ['a request that fails its schema', new ValidationError('body', t.String(), 1)],
    ['an unknown path', new NotFoundError()],
    ['an unreadable body', new ParseError()],
    ['a bad cookie signature', new InvalidCookieSignature('session')],
    ['a wrong file type', new InvalidFileType('file', 'image/png')],
  ])('is false for what Elysia answers itself: %s', (_name, error) => {
    expect(isUnexpected(error)).toBe(false);
  });

  test.each([
    ['a plain Error', new Error('boom')],
    ['an InternalServerError', new InternalServerError()],
    ['a string', 'boom'],
    ['null', null],
    ['an object carrying the code of a failed schema', { code: 'VALIDATION' }],
    [
      'an Error carrying the code of an unknown path',
      Object.assign(new Error('x'), { code: 'NOT_FOUND' }),
    ],
  ])('is true for anything else: %s', (_name, error) => {
    expect(isUnexpected(error)).toBe(true);
  });
});
