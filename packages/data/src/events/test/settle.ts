// A macrotask runs after every promise reaction queued so far: once it has run, the code under
// test has done all it can without a new answer from the store, a new event or a timer.
export function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}
