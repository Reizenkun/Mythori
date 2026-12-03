/** A model as the stub lists it: an id, and any other field a service's list carries. */
export type StubModel = { id: string } & Record<string, unknown>;

export interface ServiceStubSetup {
  /** The key the stub asks for; null when it asks for none. */
  apiKey: string | null;
  models: StubModel[];
  /** The list answers any key, as a service whose list is public does; only its key request asks. */
  isListPublic?: boolean;
}

/** One request the stub got, in the order it came. */
export interface StubRequest {
  method: string;
  /** The path with its query. */
  path: string;
  authorization: string | null;
}

export interface ServiceStub {
  /** http://127.0.0.1:<port>/v1 */
  baseUrl: string;
  requests: StubRequest[];
  close(): Promise<void>;
}
