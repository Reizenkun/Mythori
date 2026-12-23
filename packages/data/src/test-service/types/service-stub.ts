/** A model as the stub lists it: an id, and any other field a service's list carries. */
export type StubModel = { id: string } & Record<string, unknown>;

/** How a streamed answer ends, as an OpenAI-compatible service names it. */
export type StubFinish = 'stop' | 'length' | 'content_filter';

/**
 * What the stub plays to one chat request: `text` streams the content in one piece and then the
 * finish with the stub's token count; `error` answers the status with the message in JSON and the
 * given headers; `silent` writes nothing, until the client gives up or the stub closes; `broken`
 * destroys the connection: at the `start`, before any byte; in a `stream`, after its first event
 * with the content; in the `body` of an answer that is no stream, after the part of it given.
 */
export type StubChatAnswer =
  | { kind: 'text'; content: string; finish?: StubFinish }
  | { kind: 'error'; status: number; message: string; headers?: Record<string, string> }
  | { kind: 'silent' }
  | { kind: 'broken'; at: 'start' }
  | { kind: 'broken'; at: 'stream'; content: string }
  | { kind: 'broken'; at: 'body'; body: string };

export interface ServiceStubSetup {
  /** The key the stub asks for; null when it asks for none. */
  apiKey: string | null;
  models: StubModel[];
  /** The list answers any key, as a service whose list is public does; only its key request asks. */
  isListPublic?: boolean;
  /**
   * Asked once per chat request that came whole, with the right key, asking for a stream.
   * Absent: the chat path answers 404, as any unknown path does. A promise makes the client wait
   * for its answer; one that rejects is an error nobody handles.
   */
  chat?: (request: StubRequest) => StubChatAnswer | Promise<StubChatAnswer>;
  /** The port to listen on; a free one when left out. */
  port?: number;
}

/**
 * One request the stub got, in the order it came. A chat request is recorded once its body came
 * whole, before it is answered.
 */
export interface StubRequest {
  method: string;
  /** The path with its query. */
  path: string;
  authorization: string | null;
  /** A chat request's body, read as a JSON object. Absent on every other request. */
  body?: Record<string, unknown>;
}

export interface ServiceStub {
  /** http://127.0.0.1:<port>/v1 */
  baseUrl: string;
  requests: StubRequest[];
  close(): Promise<void>;
}
