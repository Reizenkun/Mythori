import { describe, expect, test } from 'vitest';
import { RUN_REPORT_REASONS_LIMIT, runReport } from '../../src/schemas/runs.ts';

const report = {
  jobs: 12,
  done: 5,
  failed: 2,
  stale: 1,
  split: 1,
  cancelled: 1,
  waiting: 1,
  running: 1,
  left: 3,
  unlisted: 0,
  reasons: [
    { of: 'failed', errorClass: 'transient', reason: null, count: 2 },
    { of: 'stale', errorClass: null, reason: 'the source line changed', count: 1 },
  ],
};

function reasonsOf(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    of: 'stale',
    errorClass: null,
    reason: `reason ${index}`,
    count: 1,
  }));
}

describe('runReport', () => {
  test('parses a full report', () => {
    expect(runReport.parse(report)).toEqual(report);
  });

  test('takes as many reasons as the limit', () => {
    const full = { ...report, reasons: reasonsOf(RUN_REPORT_REASONS_LIMIT) };
    expect(runReport.safeParse(full).success).toBe(true);
  });

  test.each(Object.keys(report))('refuses a report without %s', (field) => {
    const changed = Object.fromEntries(Object.entries(report).filter(([key]) => key !== field));
    expect(runReport.safeParse(changed).success).toBe(false);
  });

  test.each([
    { name: 'a negative count', changed: { ...report, done: -1 } },
    { name: 'a fractional count', changed: { ...report, waiting: 0.5 } },
    {
      name: 'one reason past the limit',
      changed: { ...report, reasons: reasonsOf(RUN_REPORT_REASONS_LIMIT + 1) },
    },
    {
      name: 'a reason of an unknown kind',
      changed: {
        ...report,
        reasons: [{ of: 'cancelled', errorClass: null, reason: null, count: 1 }],
      },
    },
    {
      name: 'a reason with a negative count',
      changed: {
        ...report,
        reasons: [{ of: 'failed', errorClass: null, reason: null, count: -1 }],
      },
    },
  ])('refuses $name', ({ changed }) => {
    expect(runReport.safeParse(changed).success).toBe(false);
  });
});
