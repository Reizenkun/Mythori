/** Reads one thing of the backend again behind what the page already shows. */
export interface QuietReading {
  /** Resolves when a reading sent after this call has ended, well or not. */
  ask(): Promise<void>;
  /** The page changed: a reading that is out is now older than the page. */
  changed(): void;
  /** Lets go whoever waits. Nothing is read or taken after it. */
  stop(): void;
}
