import { describe, expect, test } from 'vitest';
import { toRefusal } from '../../tools/api/index.ts';

describe('toRefusal', () => {
  test.each([
    { name: 'a body that is not JSON', body: '<html>Bad Gateway</html>' },
    { name: 'an empty body', body: '' },
    { name: 'a body without error', body: JSON.stringify({ message: 'not found' }) },
    { name: 'a code that is not a string', body: JSON.stringify({ error: { code: 404 } }) },
  ])('$name is no refusal', ({ body }) => {
    expect(toRefusal(404, body)).toBeNull();
  });

  test('a code alone gives the status and the code', () => {
    const body = JSON.stringify({ error: { code: 'auth.token_invalid' } });

    expect(toRefusal(401, body)).toStrictEqual({ httpStatus: 401, code: 'auth.token_invalid' });
  });

  test('a refusal with the request part and its issues gives them', () => {
    const issues = [
      { path: 'name', message: 'Expected a string' },
      { path: 'models.0.id', message: 'Required' },
    ];
    const body = JSON.stringify({ error: { code: 'request.invalid', on: 'body', issues } });

    expect(toRefusal(422, body)).toStrictEqual({
      httpStatus: 422,
      code: 'request.invalid',
      on: 'body',
      issues,
    });
  });
});
