const MICROSECONDS_PER_MS = 1000;

/** The processor time of this thread, user and system together, that `read` took, in milliseconds. */
export function processorMs(read: () => unknown): number {
  const before = process.threadCpuUsage();
  read();
  const spent = process.threadCpuUsage(before);
  return (spent.user + spent.system) / MICROSECONDS_PER_MS;
}
