/** One thing the backend closes when it stops. */
export interface StopStep {
  /** How the journal names it: "the listener", "the queue's loop", "the database". */
  name: string;
  /** How long the stop waits for it before it goes on to the next. */
  limitMs: number;
  run: () => Promise<void>;
}

/**
 * How the stop ended: its own exit code and the journal's last line. When the journal loses that
 * line, the process exits with the lost journal's code in place of this one.
 */
export interface StopEnd {
  exitCode: number;
  lastLine: string;
}
