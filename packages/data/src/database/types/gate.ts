/**
 * A gate before a test server. While open it passes each connection both ways to the server;
 * once silenced it keeps every new connection and never answers it.
 */
export interface Gate {
  port: number;
  /** Every connection accepted from now on is kept and never answered. */
  silence(): void;
  /** Destroys both ends of every connection already passing through. */
  cut(): void;
  /**
   * Every connection already passing carries nothing more, in either direction. One that holds
   * unread bytes stays open: a paused socket does not see the other side's end behind them, and
   * pg writes its goodbye before it ends.
   */
  stall(): void;
  /** Destroys every connection and closes the gate. */
  close(): Promise<void>;
}
