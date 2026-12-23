/** One answer of the backend, as the journey keeps it. */
export interface Asked {
  method: string;
  /** The route as buildApp spells it, its parameters not filled. */
  route: string;
  status: number;
  /** The status line, every header and the body. */
  text: string;
  body: string;
}

export interface SendOptions {
  /** Fill the route's parameters, such as `:id`, `:field` and `:action`. */
  params?: Record<string, string>;
  /** The query with its question mark: the route is kept without it. */
  query?: string;
  body?: string;
  /** The body's type; JSON when left out. */
  type?: string;
  /** The answer goes on until it is let go: only its first event is read, or up to `until`. */
  stream?: boolean;
  /** A text of the event a stream is read to, that event included. */
  until?: string;
  /** Asks a stream to replay the stored events after this id. */
  lastEventId?: string;
  /** The request's limit; the journey's own when left out. */
  limitMs?: number;
}

/** Sends a request, keeps its answer and holds it to the status. */
export type Ask = (
  status: number,
  method: string,
  route: string,
  options?: SendOptions,
) => Promise<Asked>;
