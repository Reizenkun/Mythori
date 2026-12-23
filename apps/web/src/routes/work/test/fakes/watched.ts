/** Tells whether the promise has resolved by now, without waiting for it. */
export function watched(promise: Promise<void>) {
  const watch = { hasEnded: false };
  promise.then(() => {
    watch.hasEnded = true;
  });
  return watch;
}
