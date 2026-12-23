// Loaded into the real entry with --import, before its own code: the journal fails at the stop's
// last line and takes every other write. The stream itself is left whole, so it tells of no
// error. The text is the last line main-stop.test.ts looks for in the other stops.

const LAST_LINE = 'backend: stopped in order\n';

const { stderr } = process;
const write = stderr.write;

stderr.write = (...args: unknown[]): boolean => {
  if (args[0] !== LAST_LINE) {
    return Reflect.apply(write, stderr, args);
  }
  const done = args.at(-1);
  if (typeof done === 'function') {
    process.nextTick(done, new Error('the journal is gone'));
  }
  return true;
};
