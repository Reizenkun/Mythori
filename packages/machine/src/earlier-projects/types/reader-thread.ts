export interface ReaderBounds {
  limitMs: number;
  /** The limit the answer names, when `limitMs` is what is left of a longer one. */
  wholeLimitMs?: number;
  /** How long a thread told to end is waited for. */
  graceMs: number;
  signal?: AbortSignal;
  /** Called when the thread says that it runs. */
  onStarted?: () => void;
}

/** What is used of a thread. */
export interface ReaderThread {
  on(event: 'message' | 'error' | 'exit', listener: (value: unknown) => void): unknown;
  terminate(): Promise<unknown>;
  unref(): void;
}

/** What came of a thread, and whether it has ended. */
export type ReaderSettled =
  | { kind: 'answered'; answer: unknown; threadEnded: boolean }
  | { kind: 'failed'; detail: string; threadEnded: boolean }
  | { kind: 'cut'; cause: 'limit' | 'stopped'; threadEnded: boolean };
