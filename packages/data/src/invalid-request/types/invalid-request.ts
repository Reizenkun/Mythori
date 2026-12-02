/** One reason a request was rejected: where in the request part it lies, and what is wrong. */
export interface InvalidRequestIssue {
  /** The field's place, dotted (`a.b.1.c`); `root` for the request part itself. */
  path: string;
  message: string;
}

/** The answer to a request whose part fails its schema. It never holds a value the request sent. */
export interface InvalidRequestBody {
  /** `on` names the request part: body, query, params, headers or cookie. */
  error: { code: 'request.invalid'; on: string; issues: InvalidRequestIssue[] };
}
