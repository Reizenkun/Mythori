import { describe, expect, test } from 'vitest';
import { breakDetail } from '../../tools/failure-text/index.ts';
import type { StreamBreak } from '../../types/events.ts';

describe('breakDetail', () => {
  test.each<{ reason: StreamBreak; detail: string }>([
    {
      reason: { kind: 'no_backend', failure: { code: 'backend.stopped', detail: 'C:\\x' } },
      detail: 'no_backend backend.stopped',
    },
    { reason: { kind: 'unreachable' }, detail: 'unreachable' },
    { reason: { kind: 'connect_timeout' }, detail: 'connect_timeout' },
    { reason: { kind: 'refused', httpStatus: 502, code: null }, detail: 'refused 502' },
    {
      reason: { kind: 'refused', httpStatus: 503, code: 'data.not_open' },
      detail: 'refused 503 data.not_open',
    },
    { reason: { kind: 'not_a_stream' }, detail: 'not_a_stream' },
    { reason: { kind: 'ended' }, detail: 'ended' },
    { reason: { kind: 'silent' }, detail: 'silent' },
    { reason: { kind: 'broken' }, detail: 'broken' },
    { reason: { kind: 'unreadable' }, detail: 'unreadable' },
    { reason: { kind: 'handler', detail: 'the page failed' }, detail: 'handler the page failed' },
    { reason: { kind: 'handler', detail: '' }, detail: 'handler' },
  ])('$detail', ({ reason, detail }) => {
    expect(breakDetail(reason)).toBe(detail);
  });
});
