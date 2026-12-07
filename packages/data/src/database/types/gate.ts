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
  /** Every connection already passing stays open and carries nothing more, in either direction. */
  stall(): void;
  /** Destroys every connection and closes the gate. */
  close(): Promise<void>;
}
