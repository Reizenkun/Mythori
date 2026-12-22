/** Tells whether the promise has settled by now, without waiting for it. */
export function watched(promise: Promise<unknown>) {
  const seen = { isSettled: false };
  promise.then(() => {
    seen.isSettled = true;
  });
  return seen;
}
