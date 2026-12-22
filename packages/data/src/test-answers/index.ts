export { askSeries, warmUp } from './tools/ask-series.ts';
export {
  ANSWER_DELAY_LIMIT_MS,
  ANSWER_TAIL_LIMIT_MS,
  ANSWERS_WAIT_MS,
  AT_ONCE,
  BASELINE_ASKS,
  BASELINE_WAIT_MS,
  DELAY_RESOLUTION_MS,
  JOBS,
  MIN_MEASURED,
} from './tools/limits.ts';
export { percentile, summary } from './tools/spread.ts';
export { timedKind } from './tools/timed-kind.ts';
export type { Asked, SeriesAsk, Works } from './types/answers.ts';
