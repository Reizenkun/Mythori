import type { MasterKey } from '@mythori/data/keys/index.ts';

/** What the shell writes to the backend's standard input as one JSON line when it starts it. */
export interface LaunchLine {
  token: string;
  windowOrigin: string;
  /** The key service keys are encrypted with; it reaches the backend by this line only. */
  masterKey: MasterKey;
  /** The shell's own folder of the journal and the master key, as a full path. */
  serviceFolder: string;
  /** The folder the program is installed in, as a full path. */
  programFolder: string;
}

/** What the guard of the local address checks a request against. */
export interface LocalAddress {
  token: string;
  windowOrigin: string;
  /** 0 until the server listens: the system picks the port. */
  port: number;
}

/** The parts of a request the guard reads; null when the request does not carry the header. */
export interface RequestFacts {
  method: string;
  host: string | null;
  origin: string | null;
  token: string | null;
  /** The access-control-request-method header of a preflight. */
  requestedMethod: string | null;
}

export type RefusalCode = 'auth.host_forbidden' | 'auth.origin_forbidden' | 'auth.token_invalid';

export type GuardVerdict =
  | { kind: 'pass' }
  | { kind: 'preflight' }
  | { kind: 'refuse'; status: 401 | 403; code: RefusalCode };

export interface ListeningServer {
  port: number;
  /** The address the listening socket is bound to, as the socket itself reports it. */
  address: string;
  close(): Promise<void>;
}

/** Answers a request whose handling threw past the app. */
export type EscapedErrorAnswer = (request: Request, error: unknown) => Response;

/** A step around the server's request handler, in the form the server takes in `middleware`. */
export type FetchMiddleware = (
  request: Request,
  next: () => Response | Promise<Response>,
) => Promise<Response>;
