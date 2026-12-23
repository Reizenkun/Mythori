/** What an echo service does with every request it gets. */
export type EchoMode =
  | { kind: 'fail'; status: number }
  | { kind: 'redirect'; to: string }
  | { kind: 'models' }
  | { kind: 'hang-up' };

export interface EchoRequest {
  mode: EchoMode['kind'];
  method: string;
  /** With its query. */
  path: string;
  /** The key header that came, if any. */
  header: 'authorization' | 'x-api-key' | 'x-goog-api-key' | null;
  /** That header's value, without a leading `Bearer `. */
  key: string | null;
  /** The answer's body held the key. */
  wasEchoed: boolean;
}

export interface EchoService {
  baseUrl: string;
  /** Every request so far, recorded before its answer. */
  requests: EchoRequest[];
  /** Read at each request; `models` at first. */
  mode: EchoMode;
  close(): Promise<void>;
}
