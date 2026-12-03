/** Where faults no request's handling caught are announced: the process itself. */
export interface FaultSource {
  on(
    event: 'uncaughtException' | 'unhandledRejection',
    listener: (error: unknown) => void,
  ): unknown;
}

/** The journal a fault's record goes to: standard error. */
export interface JournalStream {
  write(text: string, done: (error?: Error | null) => void): boolean;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface FaultWatch {
  source: FaultSource;
  journal: JournalStream;
  exit: (code: number) => void;
}
