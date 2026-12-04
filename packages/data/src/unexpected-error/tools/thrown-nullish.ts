/**
 * Stands for a null or undefined that the hook's own work failed with. Elysia reads a thrown
 * value's code before any error hook sees it, and fails on these two.
 */
export class ThrownNullish extends Error {
  readonly thrown: null | undefined;

  constructor(thrown: null | undefined) {
    super(`a thrown ${String(thrown)}`);
    this.name = 'ThrownNullish';
    this.thrown = thrown;
  }
}
