import type { ELDHistogram } from 'node:perf_hooks';
import type { Asked } from '../types/answers.ts';

/** The time at the share p of the times sorted, undefined for none: the median at 0.5. */
export function percentile(times: readonly number[], p: number): number | undefined {
  if (times.length === 0) {
    return undefined;
  }
  const sorted = times.toSorted((one, other) => one - other);
  return sorted[Math.ceil(p * sorted.length) - 1];
}

/** The median, 95th percentile and maximum of the times; n/a for none. */
export function spread(times: readonly number[]): string {
  const shown = (p: number): string => {
    const time = percentile(times, p);
    return time === undefined ? 'n/a' : `${time.toFixed(1)} ms`;
  };
  return `median ${shown(0.5)}, 95th percentile ${shown(0.95)}, maximum ${shown(1)}`;
}

/**
 * A line of the answers, from the due moment and from the sending, and of the event loop's delay
 * while they were asked; n/a for none.
 */
export function summary(
  what: string,
  asked: readonly Asked<unknown>[],
  delay: ELDHistogram,
): string {
  const delayShown = (nanoseconds: number): string =>
    delay.count === 0 ? 'n/a' : `${(nanoseconds / 1e6).toFixed(1)} ms`;
  return (
    `${what}: ${asked.length}; from the due moment, judged: ${spread(asked.map((each) => each.ms))}; ` +
    `from the sending: ${spread(asked.map((each) => each.sentMs))}; ` +
    `the event loop's delay at p50 ${delayShown(delay.percentile(50))}, ` +
    `p99 ${delayShown(delay.percentile(99))}, maximum ${delayShown(delay.max)}`
  );
}
