import type { Trouble } from './trouble.ts';

/** What one reading of the backend gave the page. Loading: no answer has come yet. */
export type ReadingState<T> =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'shown'; value: T };

export interface Reading<T> {
  readonly state: ReadingState<T>;
  /** A request is out: the first one, or one more after a failure that is still shown. */
  readonly isOut: boolean;
  /** Reads, or reads again after a failure; does nothing while a request is out. */
  load(): Promise<void>;
  /** Ends the request that is out, drops its answer and asks nothing more. */
  stop(): void;
}
