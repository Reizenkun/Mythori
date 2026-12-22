import { reasonOf } from '@mythori/data/errors/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';

/** The line on standard input that asks the backend to stop, without its line break. */
export const STOP_LINE = 'stop';

// The longest line that asks for a stop: a line break may be a carriage return and a newline.
const LONGEST_STOP_LINE = `${STOP_LINE}\r`;

// No line of the journal quotes what came: a launch line sent twice would hold the master key.
const UNKNOWN_LINE = 'backend: a line on standard input that is not the stop line was ignored\n';
const NO_LONGER_ASKED = 'a stop can no longer be asked';
const INPUT_ENDED = `backend: standard input ended; ${NO_LONGER_ASKED}\n`;

/**
 * Resolves when a whole line equal to STOP_LINE has come. Never rejects: when the stream ends or
 * fails before that line, the journal says so and the promise stays pending, because the backend
 * goes on without its standard input. Any other line is ignored, and the first one is told in the
 * journal. The stream may be paused, as the launch line's reader leaves it. It hears what comes
 * after the call, so it is called in the hand-over of the launch line's reader.
 *
 * The stream's encoding is left as it is. Setting it again drops the bytes of a character the
 * stream has read only in part, and what is left of a broken line could then read as the stop
 * line.
 */
export function whenStopAsked(stdin: NodeJS.ReadableStream, journal: JournalWrite): Promise<void> {
  return new Promise((resolve) => {
    // The line being read. One longer than any stop line is not kept, only known to be too long,
    // so that input with no line break does not gather in memory.
    let line = '';
    let isTooLong = false;
    let hasToldUnknownLine = false;
    let isReading = true;

    const take = (piece: string): void => {
      if (line.length + piece.length > LONGEST_STOP_LINE.length) {
        isTooLong = true;
      }
      line = isTooLong ? '' : line + piece;
    };
    const stopReading = (): void => {
      isReading = false;
      stdin.off('data', onData);
      stdin.off('end', onEnd);
    };
    const onData = (chunk: string | Buffer): void => {
      const pieces = chunk.toString().split('\n');
      // What follows the last newline has no end yet.
      const unfinished = pieces.pop() ?? '';
      for (const piece of pieces) {
        take(piece);
        if (line === STOP_LINE || line === LONGEST_STOP_LINE) {
          stopReading();
          stdin.pause();
          resolve();
          return;
        }
        line = '';
        isTooLong = false;
        if (!hasToldUnknownLine) {
          hasToldUnknownLine = true;
          journal(UNKNOWN_LINE);
        }
      }
      take(unfinished);
    };
    const onEnd = (): void => {
      stopReading();
      journal(INPUT_ENDED);
    };
    // Stays for the life of the process: a pipe that fails while the backend stops, or after its
    // end is told, is no fault of the process.
    const onError = (error: unknown): void => {
      if (!isReading) {
        return;
      }
      stopReading();
      journal(`backend: standard input failed: ${reasonOf(error)}; ${NO_LONGER_ASKED}\n`);
    };
    stdin.on('error', onError);
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    // A data listener does not start a stream that was paused before.
    stdin.resume();
  });
}
