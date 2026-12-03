/** Takes one whole journal record, ending in a newline. */
export type JournalWrite = (text: string) => void;

/** The answer to an error no route foresaw. It never holds the error's text. */
export interface UnexpectedErrorBody {
  error: { code: 'server.unexpected' };
}

/** What a journal record of an unexpected error is built from. */
export interface UnexpectedFailure {
  at: Date;
  method: string;
  /** The request's path without its query string. */
  path: string;
  error: unknown;
}

/** A fault no request's handling caught: the process ends after it. */
export interface ProcessFault {
  at: Date;
  kind: 'uncaught exception' | 'unhandled rejection';
  error: unknown;
}
