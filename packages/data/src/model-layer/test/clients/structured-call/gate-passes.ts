import { vi } from 'vitest';
import { gateOf } from '../../../tools/service-gate.ts';

/** How long after the `earlier` time in `at` the `later` one came: NaN when one is missing, and no comparison passes on NaN. */
export function between(at: readonly number[], later: number, earlier: number): number {
  return Number(at[later]) - Number(at[earlier]);
}

/**
 * When the gate let each request go: the gap it keeps is between these. Measured where the request reaches
 * the service, the SDK's work in between took up to 12 ms longer for one request than for the next on a busy
 * machine, and 488 ms of a 500 ms gap failed 2 runs of the gate's tests in 10. A first request's work took
 * 42 to 89 ms in a new process, and 187 and 188 ms of a 200 ms gap failed two runs.
 * The times are read by the gate's clock, `performance.now()`.
 */
export function passes(model: object): number[] {
  const gate = gateOf(model);
  if (gate === null) throw new Error('the model has no gate');
  const pass = gate.pass.bind(gate);
  const at: number[] = [];
  vi.spyOn(gate, 'pass').mockImplementation(async (signal?: AbortSignal) => {
    await pass(signal);
    at.push(performance.now());
  });
  return at;
}
