import { Elysia } from 'elysia';
import { invalidRequestBody } from './tools/invalid-request-body.ts';

/**
 * Answers a request whose part fails its schema with where it failed and why. Elysia's own
 * answer sends the whole part back, and a body may carry a service's key, so only each issue's
 * path and message are taken, never a value. A hook covers only the routes added after it: the
 * app uses this one before any route. It adds no route: routes.ts is the place a part's shape
 * has for a hook on requests.
 */
export function invalidRequestAnswer() {
  return new Elysia({ name: 'invalid-request' }).onError(
    { as: 'global' },
    ({ code, error, set }) => {
      if (code !== 'VALIDATION') {
        return;
      }
      const issues = error.all.map((issue) => ({ path: issue.path, message: issue.message }));
      set.status = 422;
      return invalidRequestBody(error.type, issues);
    },
  );
}
