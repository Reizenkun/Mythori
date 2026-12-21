/** One thing the backend closes when it stops. */
export interface StopStep {
  /** How the journal names it: "the listener", "the database". */
  name: string;
  /** How long the stop waits for it before it goes on to the next. */
  limitMs: number;
  run: () => Promise<void>;
}

/** How the stop ended: the process's exit code and the journal's last line. */
export interface StopEnd {
  exitCode: number;
  lastLine: string;
}
