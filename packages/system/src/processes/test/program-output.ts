import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { hasProgramEnded } from '../system/program-exit.ts';

/** The first line a program writes to a stream; rejects when the stream ends before one. */
export function firstLine(stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    stream.setEncoding('utf8');
    // The stream is read to its end, past the first line too, so its pipe never fills.
    stream.on('data', (chunk: string) => {
      text += chunk;
      const lineEnd = text.indexOf('\n');
      if (lineEnd !== -1) {
        resolve(text.slice(0, lineEnd).trimEnd());
      }
    });
    stream.once('end', () => {
      reject(new Error(`the stream ended before a whole line: ${JSON.stringify(text)}`));
    });
  });
}

/** The exit code of a program once it has ended; null when a signal ended it. */
export function exitCode(child: ChildProcess): Promise<number | null> {
  if (hasProgramEnded(child)) {
    return Promise.resolve(child.exitCode);
  }
  return new Promise((resolve) => {
    child.once('exit', (code) => {
      resolve(code);
    });
  });
}
