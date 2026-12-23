import type { ApiAnswer } from '../../types/api.ts';
import type { Reading, ReadingState } from '../../types/reading.ts';

type Read<T> = (signal: AbortSignal) => Promise<ApiAnswer<T>>;

class PageReading<T> implements Reading<T> {
  state = $state.raw<ReadingState<T>>({ step: 'loading' });
  isOut = $state.raw(false);

  readonly #read: Read<T>;
  // Aborts the request that is out; aborted, it is also the mark of the stop.
  readonly #stopped = new AbortController();

  constructor(read: Read<T>) {
    this.#read = read;
  }

  async load(): Promise<void> {
    if (this.isOut || this.#stopped.signal.aborted) {
      return;
    }
    this.isOut = true;
    const answer = await this.#read(this.#stopped.signal);
    if (this.#stopped.signal.aborted) {
      return;
    }
    this.isOut = false;
    this.state =
      answer.status === 'ok'
        ? { step: 'shown', value: answer.value }
        : { step: 'failed', trouble: answer };
  }

  stop(): void {
    this.#stopped.abort();
  }
}

/**
 * What a page shows of one route that it reads once. `read` never rejects, and nothing is asked
 * before load().
 */
export function createReading<T>(read: Read<T>): Reading<T> {
  return new PageReading(read);
}
