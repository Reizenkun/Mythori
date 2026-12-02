import { Elysia, ValidationError } from 'elysia';
import { invalidRequestBody } from './tools/invalid-request-body.ts';
import { dottedPathOf, hasDottedPaths } from './tools/issue-path.ts';

/**
 * Answers a request whose part fails its schema with where it failed and why. Elysia's own
 * answer sends the whole part back, and a body may carry a service's key, so only each issue's
 * path and message are taken, never a value. A hook covers only the routes added after it: the
 * app uses this one before any route. It adds no route: routes.ts is the place a part's shape
 * has for a hook on requests.
 */
export function invalidRequestAnswer() {
  return new Elysia({ name: 'invalid-request' }).onError({ as: 'global' }, ({ error, set }) => {
    // By its class, not its code: Elysia hands the hook an error's own code, so any error can
    // call itself VALIDATION, and reading issues from one that holds none would throw here.
    if (!(error instanceof ValidationError)) {
      return;
    }
    // A route with a TypeBox schema gets its paths as JSON Pointers: the answer gives every
    // path in the one dotted form.
    const isDotted = hasDottedPaths(error.validator);
    const issues = error.all.map((issue) => {
      const path = isDotted ? issue.path : dottedPathOf(issue.path);
      return { path, message: issue.message };
    });
    set.status = 422;
    return invalidRequestBody(error.type, issues);
  });
}
