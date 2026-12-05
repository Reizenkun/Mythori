import { afterEach, describe, expect, test, vi } from 'vitest';
import { writeJournal } from '../../src/system/journal.ts';

const RECORD = 'backend: unexpected error at 2026-12-02T10:00:00.000Z on GET /api/throws\n';

describe('writeJournal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('hands its text to standard error and writes nothing to standard output', () => {
    const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    writeJournal(RECORD);
    expect(stderrWrite).toHaveBeenCalledTimes(1);
    expect(stderrWrite).toHaveBeenCalledWith(RECORD);
    expect(stdoutWrite).not.toHaveBeenCalled();
  });
});
