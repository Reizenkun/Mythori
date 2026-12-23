import type { PassSetup } from '../../../types/dispatcher.ts';
import { within } from '../waits.ts';

/**
 * The call's answer, or what it throws, also when it throws at the call. A call that has not
 * answered within the setup's limit is told once as a fault, and the wait goes on. The timer is
 * cleared when the call ends. What the call gives is taken once: a thenable that begins its work
 * when it is awaited is begun once, and a plain value is the answer.
 */
export async function toldOf<T>(
  setup: PassSetup,
  call: { what: string; ask: () => Promise<T>; jobId?: number },
): Promise<T> {
  const { what, ask, jobId } = call;
  // Read at the call: a setup changed while the call is out does not move its limit.
  const { callLimitMs } = setup;
  // A throw at the call rejects this function, as the call's rejection would. Taken once into one
  // promise, which both the wait and the answer read.
  const asked = Promise.resolve(ask());
  if (!(await within(asked, callLimitMs))) {
    setup.runner.onFault({
      where: 'pass',
      message: `${what} has not answered for ${callLimitMs} ms: the pass waits for it`,
      ...(jobId === undefined ? {} : { jobId }),
    });
  }
  // A rejection after the limit is thrown here, as one in time is thrown by the wait.
  return await asked;
}
