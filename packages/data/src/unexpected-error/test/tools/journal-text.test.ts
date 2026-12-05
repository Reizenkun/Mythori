import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, test } from 'vitest';
import { journalText, processFaultRecord, unreadableErrorText } from '../../tools/journal-text.ts';
import type { ProcessFault } from '../../types/unexpected-error.ts';

const AT = new Date('2026-12-02T10:00:00.000Z');
const HEADER = 'backend: unexpected error at 2026-12-02T10:00:00.000Z on GET /boom';
const NO_STACK = '  (no stack shown)';

// Where V8 starts the stack's frames.
const FRAMES_START = '\n    at ';

// Shaped like a query's parameter that holds a service key's cipher.
const PARAMETER = 'cipher-0f9e8d7c6b5a';

const CLIP_LENGTH = 4_000;
const LONG_LENGTH = 100_000;
const HUGE_LENGTH = 10_000_000;
// A hostile input must not hold the request: the record is built while the answer waits.
const QUICK_MS = 1_000;

function recordOf(error: unknown, path = '/boom'): string {
  return journalText({ at: AT, method: 'GET', path, error });
}

/** The frames of a stack, as V8 wrote them, without the text above them. */
function framesOf(error: Error): string {
  const stack = String(error.stack);
  return stack.slice(stack.indexOf(FRAMES_START) + 1);
}

function clipped(character: string): string {
  return `${character.repeat(CLIP_LENGTH)}... (${LONG_LENGTH - CLIP_LENGTH} more characters)`;
}

function chainOf(depth: number): Error {
  let error = new Error(`level ${depth}`);
  for (let level = depth - 1; level >= 0; level -= 1) {
    error = new Error(`level ${level}`, { cause: error });
  }
  return error;
}

function causeLinesOf(record: string): string[] {
  return record.split('\n').filter((line) => line.startsWith('  caused by: '));
}

describe('journalText: what failed', () => {
  test('an Error gives its name, its message and its frames, and the record ends in one line break', () => {
    const error = new Error('boom');
    expect(recordOf(error)).toBe(`${HEADER}\n  Error: boom\n${framesOf(error)}\n`);
  });

  test('an Error with a string code gives the code after its name', () => {
    const error = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    expect(recordOf(error)).toBe(
      `${HEADER}\n  Error [ECONNREFUSED]: refused\n${framesOf(error)}\n`,
    );
  });

  test('an Error whose code is not a string gives no code', () => {
    const error = Object.assign(new Error('refused'), { code: 23505 });
    expect(recordOf(error)).toBe(`${HEADER}\n  Error: refused\n${framesOf(error)}\n`);
  });

  test('a failed query gives its SQL and leaves its parameters out', () => {
    const error = new DrizzleQueryError('select key from services where id = $1', [PARAMETER]);
    const record = recordOf(error);
    expect(record).toBe(
      `${HEADER}\n  failed database query: select key from services where id = $1 (parameters left out)\n${framesOf(error)}\n`,
    );
    expect(record).not.toContain(PARAMETER);
  });

  test('an AggregateError with an empty message gives the errors inside it', () => {
    const error = new AggregateError([new Error('one'), new Error('two')]);
    expect(recordOf(error)).toBe(
      `${HEADER}\n  AggregateError: Error: one; Error: two\n${framesOf(error)}\n`,
    );
  });

  test.each([
    ['thrown', (inner: Error) => new AggregateError([inner])],
    [
      'as a cause',
      (inner: Error) => new Error('save failed', { cause: new AggregateError([inner]) }),
    ],
  ])('a failed query inside an AggregateError %s keeps its parameters out', (_name, wrap) => {
    const query = 'select key from services where id = $1';
    const record = recordOf(wrap(new DrizzleQueryError(query, [PARAMETER])));
    expect(record).toContain(`failed database query: ${query} (parameters left out)`);
    expect(record).not.toContain(PARAMETER);
    expect(record).not.toContain('params:');
  });

  test('seven errors inside an AggregateError give five and the count of the rest', () => {
    const inner = Array.from({ length: 7 }, (_, n) => new Error(`inner ${n}`));
    const shown = [0, 1, 2, 3, 4].map((n) => `Error: inner ${n}`).join('; ');
    expect(recordOf(new AggregateError(inner)).split('\n')[1]).toBe(
      `  AggregateError: ${shown}; ... (2 more)`,
    );
  });

  test('an AggregateError inside an AggregateError gives its name and count only', () => {
    const nested = new AggregateError([new Error('deep member'), new Error('another')]);
    const record = recordOf(new AggregateError([nested, new Error('two')]));
    expect(record.split('\n')[1]).toBe('  AggregateError: AggregateError of 2 errors; Error: two');
    expect(record).not.toContain('deep member');
  });

  test('a thrown string gives its text and no stack', () => {
    expect(recordOf('boom')).toBe(`${HEADER}\n  a thrown string: boom\n${NO_STACK}\n`);
  });

  test.each([
    ['a number', 42, 'a thrown number'],
    ['an object', { key: PARAMETER }, 'a thrown object'],
    ['null', null, 'a thrown null'],
    ['undefined', undefined, 'a thrown undefined'],
  ])('any other value gives only its kind: %s', (_name, error, what) => {
    const record = recordOf(error);
    expect(record).toBe(`${HEADER}\n  ${what}\n${NO_STACK}\n`);
    expect(record).not.toContain(PARAMETER);
  });

  test('the fixed record of an unreadable error has the header and one line', () => {
    const failure = { at: AT, method: 'GET', path: '/boom', error: new Error('boom') };
    expect(unreadableErrorText(failure)).toBe(
      `${HEADER}\n  (the error's text could not be read)\n`,
    );
  });
});

describe('journalText: causes', () => {
  test('a cause gives its name, its code and its message on a line of its own', () => {
    const cause = Object.assign(new Error('connection lost'), { name: 'error', code: '08006' });
    const error = new Error('save failed', { cause });
    expect(recordOf(error)).toBe(
      `${HEADER}\n  Error: save failed\n  caused by: error [08006]: connection lost\n${framesOf(error)}\n`,
    );
  });

  test('a failed query as a cause gives its SQL without its parameters', () => {
    const cause = new DrizzleQueryError('select 1 where $1', [PARAMETER]);
    const record = recordOf(new Error('save failed', { cause }));
    expect(causeLinesOf(record)).toEqual([
      '  caused by: failed database query: select 1 where $1 (parameters left out)',
    ]);
    expect(record).not.toContain(PARAMETER);
  });

  test('a cause that is not an Error gives its kind', () => {
    const record = recordOf(new Error('save failed', { cause: 'socket closed' }));
    expect(causeLinesOf(record)).toEqual(['  caused by: a thrown string: socket closed']);
  });

  test('seven causes give five lines', () => {
    const record = recordOf(chainOf(7));
    expect(causeLinesOf(record)).toEqual(
      [1, 2, 3, 4, 5].map((n) => `  caused by: Error: level ${n}`),
    );
  });

  test('a cycle of causes ends', () => {
    const first = new Error('first');
    const second = new Error('second', { cause: first });
    first.cause = second;
    expect(causeLinesOf(recordOf(first))).toHaveLength(5);
  });

  test("PostgreSQL's detail, where and hint are never read", () => {
    const readFields: string[] = [];
    const cause = Object.assign(new Error('duplicate key value'), { name: 'error', code: '23505' });
    for (const field of ['detail', 'where', 'hint']) {
      Object.defineProperty(cause, field, {
        get: () => {
          readFields.push(field);
          return PARAMETER;
        },
      });
    }
    const error = new DrizzleQueryError('insert into services values ($1)', [PARAMETER], cause);
    const record = recordOf(error);
    expect(causeLinesOf(record)).toEqual(['  caused by: error [23505]: duplicate key value']);
    expect(record).not.toContain(PARAMETER);
    expect(readFields).toEqual([]);
  });
});

describe('journalText: clipping', () => {
  test('a long message is cut, with the count of what was left out', () => {
    const record = recordOf(new Error('m'.repeat(LONG_LENGTH)));
    expect(record.split('\n')[1]).toBe(`  Error: ${clipped('m')}`);
  });

  test('a long query is cut', () => {
    const record = recordOf(new DrizzleQueryError('q'.repeat(LONG_LENGTH), [PARAMETER]));
    expect(record.split('\n')[1]).toBe(
      `  failed database query: ${clipped('q')} (parameters left out)`,
    );
    expect(record).not.toContain(PARAMETER);
  });

  test('a long path is cut', () => {
    const record = recordOf(new Error('boom'), `/${'p'.repeat(LONG_LENGTH - 1)}`);
    expect(record.split('\n')[0]).toBe(
      `backend: unexpected error at 2026-12-02T10:00:00.000Z on GET /${clipped('p').slice(1)}`,
    );
  });

  test('long frames are cut', () => {
    const error = new Error('boom');
    error.stack = `Error: boom${'\n    at frame'.repeat(1_000)}`;
    const frames = '\n    at frame'.repeat(1_000).slice(1);
    const kept = frames.slice(0, CLIP_LENGTH);
    expect(recordOf(error)).toBe(
      `${HEADER}\n  Error: boom\n${kept}... (${frames.length - CLIP_LENGTH} more characters)\n`,
    );
  });
});

describe('journalText: the stack', () => {
  test('an empty message keeps the frames below the first line', () => {
    const error = new Error('');
    expect(recordOf(error)).toBe(`${HEADER}\n  Error: \n${framesOf(error)}\n`);
  });

  test('a message of several lines keeps the frames below it', () => {
    const error = new Error('first line\nsecond line');
    expect(recordOf(error)).toBe(
      `${HEADER}\n  Error: first line\nsecond line\n${framesOf(error)}\n`,
    );
  });

  test('a message changed before the stack was first read keeps the frames and the new text', () => {
    const error = new Error('old text');
    error.message = 'new text';
    const record = recordOf(error);
    expect(record).toBe(`${HEADER}\n  Error: new text\n${framesOf(error)}\n`);
    expect(record).not.toContain('old text');
  });

  test('a message changed after the stack was read gives no stack and none of the old text', () => {
    const error = new Error('old text');
    expect(error.stack).toContain('old text');
    error.message = 'new text';
    const record = recordOf(error);
    expect(record).toBe(`${HEADER}\n  Error: new text\n${NO_STACK}\n`);
    expect(record).not.toContain('old text');
  });

  test('a message cut to its start after the stack was read gives no stack', () => {
    const error = new Error('token 12345');
    expect(error.stack).toContain('token 12345');
    error.message = 'token';
    const record = recordOf(error);
    expect(record).toBe(`${HEADER}\n  Error: token\n${NO_STACK}\n`);
    expect(record).not.toContain('12345');
  });

  test('a failed query keeps its frames, below its parameters', () => {
    const error = new DrizzleQueryError('select 1 where $1', [PARAMETER]);
    const record = recordOf(error);
    expect(record.endsWith(`\n${framesOf(error)}\n`)).toBe(true);
    expect(record).not.toContain(PARAMETER);
  });

  test('a failed query whose SQL holds a line like a frame and whose message was cut keeps its parameters out', () => {
    const query = "select now()\n    at time zone 'utc' where key = $1";
    const error = new DrizzleQueryError(query, [PARAMETER]);
    const stack = String(error.stack);
    const message = `Failed query: ${query}\nparams: ${PARAMETER}`;
    expect(stack).toContain(message);
    error.message = 'Failed query: select now()';
    const record = recordOf(error);
    expect(record).not.toContain(PARAMETER);
    const frames = stack.slice(stack.indexOf(message) + message.length + 1);
    expect(record.endsWith(`\n${frames}\n`)).toBe(true);
  });

  test.each([
    ['missing', undefined],
    ['not a string', 42],
  ])('a stack %s gives no stack', (_name, stack) => {
    const error = new Error('boom');
    Object.defineProperty(error, 'stack', { value: stack });
    expect(recordOf(error)).toBe(`${HEADER}\n  Error: boom\n${NO_STACK}\n`);
  });

  test('a stack with no frame lines gives no stack', () => {
    const error = new Error('boom');
    error.stack = 'Error: boom\nthrown far away';
    expect(recordOf(error)).toBe(`${HEADER}\n  Error: boom\n${NO_STACK}\n`);
  });

  test.each([
    ['a number', 42, '42'],
    ['an object', { text: 'boom' }, '[object Object]'],
  ])('a message that is %s is written as text', (_name, message, text) => {
    const error = new Error('boom');
    Object.defineProperty(error, 'message', { value: message });
    expect(recordOf(error).split('\n')[1]).toBe(`  Error: ${text}`);
  });
});

describe('journalText: hostile inputs finish at once', () => {
  test.each([
    ['a message of frame starts', () => new Error(FRAMES_START.repeat(200_000)), '/boom'],
    ['a 10 MB message', () => new Error('m'.repeat(HUGE_LENGTH)), '/boom'],
    ['a 10 MB query', () => new DrizzleQueryError('q'.repeat(HUGE_LENGTH), [PARAMETER]), '/boom'],
    ['a 10 MB path', () => new Error('boom'), `/${'p'.repeat(HUGE_LENGTH)}`],
    ['a chain of 100,000 causes', () => chainOf(LONG_LENGTH), '/boom'],
    [
      'an AggregateError of 100,000 reasons',
      () => new AggregateError(Array.from({ length: LONG_LENGTH }, () => new Error('reason'))),
      '/boom',
    ],
  ])('%s', (_name, build, path) => {
    const error = build();
    const startedAt = performance.now();
    const record = recordOf(error, path);
    const elapsedMs = performance.now() - startedAt;
    expect(elapsedMs).toBeLessThan(QUICK_MS);
    // The header, the error, five causes and the frames, each cut to its limit.
    expect(record.length).toBeLessThan(10 * CLIP_LENGTH);
  });

  test('a long message rewritten after the stack was read', () => {
    const length = 400_000;
    const quarter = 'a'.repeat(length / 4);
    const error = new Error('a'.repeat(length));
    expect(error.stack).toContain('a'.repeat(length));
    error.message = `${quarter}b${quarter}`;
    const startedAt = performance.now();
    const record = recordOf(error);
    const elapsedMs = performance.now() - startedAt;
    expect(elapsedMs).toBeLessThan(QUICK_MS);
    expect(record.endsWith(`\n${NO_STACK}\n`)).toBe(true);
  });
});

describe('journalText: the stack of named errors', () => {
  function thrownBy(work: () => unknown): Error {
    try {
      work();
    } catch (error) {
      if (error instanceof Error) {
        return error;
      }
    }
    throw new Error('the work threw no Error');
  }

  test('a Node error with a code shows its frames', () => {
    const error = thrownBy(() => new URL('not a url'));
    const record = recordOf(error);
    expect(record).not.toContain(NO_STACK);
    expect(record.endsWith(`\n${framesOf(error)}\n`)).toBe(true);
  });

  test('a name of 300 characters shows no stack', () => {
    const error = new Error('boom');
    error.name = 'N'.repeat(300);
    expect(recordOf(error).endsWith(`\n${NO_STACK}\n`)).toBe(true);
  });
});

describe('processFaultRecord', () => {
  const EXCEPTION_HEADER = 'backend: ended by an uncaught exception at 2026-12-02T10:00:00.000Z';
  const UNREADABLE = "  (the error's text could not be read)";

  function faultRecordOf(error: unknown, kind: ProcessFault['kind'] = 'uncaught exception') {
    return processFaultRecord({ at: AT, kind, error });
  }

  test.each<[ProcessFault['kind'], string]>([
    ['uncaught exception', EXCEPTION_HEADER],
    ['unhandled rejection', 'backend: ended by an unhandled rejection at 2026-12-02T10:00:00.000Z'],
  ])('an %s gives its own header', (kind, header) => {
    expect(faultRecordOf(new Error('boom'), kind).split('\n')[0]).toBe(header);
  });

  test('an Error gives its name, its message and its frames, and the record ends in one line break', () => {
    const error = new Error('boom');
    expect(faultRecordOf(error)).toBe(`${EXCEPTION_HEADER}\n  Error: boom\n${framesOf(error)}\n`);
  });

  test('a chain of causes gives a line for each cause', () => {
    expect(causeLinesOf(faultRecordOf(chainOf(2)))).toEqual([
      '  caused by: Error: level 1',
      '  caused by: Error: level 2',
    ]);
  });

  test('a failed query gives its SQL and leaves its parameters out', () => {
    const error = new DrizzleQueryError('select key from services where id = $1', [PARAMETER]);
    const record = faultRecordOf(error);
    expect(record).toBe(
      `${EXCEPTION_HEADER}\n  failed database query: select key from services where id = $1 (parameters left out)\n${framesOf(error)}\n`,
    );
    expect(record).not.toContain(PARAMETER);
  });

  test.each([
    ['null', null, 'a thrown null'],
    ['undefined', undefined, 'a thrown undefined'],
    ['a number', 42, 'a thrown number'],
    ['an object', { key: PARAMETER }, 'a thrown object'],
    ['a string', 'boom', 'a thrown string: boom'],
  ])('%s gives what it is and no stack', (_name, error, what) => {
    const record = faultRecordOf(error);
    expect(record).toBe(`${EXCEPTION_HEADER}\n  ${what}\n${NO_STACK}\n`);
    expect(record).not.toContain(PARAMETER);
  });

  test('an error whose message cannot be read gives the fixed line and does not throw', () => {
    const error = new Error();
    Object.defineProperty(error, 'message', {
      get: () => {
        throw new Error('unreadable');
      },
    });
    expect(faultRecordOf(error)).toBe(`${EXCEPTION_HEADER}\n${UNREADABLE}\n`);
  });
});
