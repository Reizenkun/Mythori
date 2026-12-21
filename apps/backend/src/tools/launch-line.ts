import { type MasterKey, masterKeyFromText } from '@mythori/data/keys/index.ts';
import type { LaunchLine } from '../types/launch.ts';

/** The most characters the launch line may hold: the shell's line is far shorter. */
export const MAX_LAUNCH_LINE_LENGTH = 65_536;

const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

// Every message names what is wrong and never quotes the line: the line holds the token and the
// master key.
const NOT_JSON = 'the launch line is not JSON';
const NOT_OBJECT = 'the launch line is not a JSON object';
const NO_TOKEN = 'the launch line holds no token of 64 lower-case hexadecimal characters';
const NO_WINDOW_ORIGIN = 'the launch line holds no window origin';
const NO_MASTER_KEY = 'the launch line holds no master key of 64 hexadecimal characters';
const NO_SERVICE_FOLDER = 'the launch line holds no service folder';
const NO_PROGRAM_FOLDER = 'the launch line holds no program folder';
const ENDED_EARLY = 'standard input ended before the launch line';
const TOO_LONG = `the launch line is longer than ${MAX_LAUNCH_LINE_LENGTH} characters`;

export function parseLaunchLine(text: string): LaunchLine {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // JSON.parse quotes its input in its own message.
    throw new Error(NOT_JSON);
  }
  const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isObject) {
    throw new Error(NOT_OBJECT);
  }
  const fields = value as Record<string, unknown>;
  const { token, windowOrigin, masterKey, serviceFolder, programFolder } = fields;
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    throw new Error(NO_TOKEN);
  }
  if (typeof windowOrigin !== 'string' || !isOrigin(windowOrigin)) {
    throw new Error(NO_WINDOW_ORIGIN);
  }
  return {
    token,
    windowOrigin,
    masterKey: masterKeyOf(masterKey),
    serviceFolder: folderOf(serviceFolder, NO_SERVICE_FOLDER),
    programFolder: folderOf(programFolder, NO_PROGRAM_FOLDER),
  };
}

// A folder is taken as the shell wrote it. The shell checks its folders before it writes the
// line, each as Unicode text and a full path (`folder_text` in the shell's src/tools/program.rs,
// with its tests), so a full path is read in one place. A null character would cut the path short
// in the system's own calls.
function folderOf(value: unknown, refusal: string): string {
  if (typeof value !== 'string' || value === '' || value.includes('\0')) {
    throw new Error(refusal);
  }
  return value;
}

// The key's own error is not passed on: the line's messages say in one way what is wrong.
function masterKeyOf(value: unknown): MasterKey {
  if (typeof value !== 'string') {
    throw new Error(NO_MASTER_KEY);
  }
  try {
    return masterKeyFromText(value);
  } catch {
    throw new Error(NO_MASTER_KEY);
  }
}

/** Whether the text is an origin as a browser sends it: scheme, host and port, no path, no slash. */
function isOrigin(text: string): boolean {
  if (!URL.canParse(text)) {
    return false;
  }
  return new URL(text).origin === text;
}

/**
 * Reads the first line of standard input and leaves the stream paused. Text that came after the
 * newline in the same chunk stays in the stream for its next reader.
 *
 * `handOver` is called once the line is parsed, in the turn in which it was taken and after the
 * rest was put back: a reader attached there misses nothing the stream gives next, neither text,
 * nor its end, nor a failure. A reader attached later, even in the continuation of the promise,
 * can miss an end or a failure. A line that is refused is not handed over.
 */
export function readLaunchLine(
  stdin: NodeJS.ReadableStream,
  handOver?: () => void,
): Promise<LaunchLine> {
  return new Promise((resolve, reject) => {
    let text = '';
    const stopReading = (): void => {
      stdin.off('data', onData);
      stdin.off('end', onEnd);
      stdin.off('error', onError);
      stdin.pause();
    };
    const onData = (chunk: string): void => {
      text += chunk;
      const newline = text.indexOf('\n');
      const lineLength = newline === -1 ? text.length : newline;
      if (lineLength > MAX_LAUNCH_LINE_LENGTH) {
        stopReading();
        reject(new Error(TOO_LONG));
        return;
      }
      if (newline === -1) {
        return;
      }
      stopReading();
      const rest = text.slice(newline + 1);
      if (rest !== '') {
        // Only once the listeners are off: an unshift calls a data listener still attached, and
        // this one would call unshift again, without end.
        stdin.unshift(rest);
      }
      let launch: LaunchLine;
      try {
        launch = parseLaunchLine(text.slice(0, newline));
      } catch (error) {
        reject(error);
        return;
      }
      handOver?.();
      resolve(launch);
    };
    const onEnd = (): void => {
      stopReading();
      reject(new Error(ENDED_EARLY));
    };
    const onError = (error: Error): void => {
      stopReading();
      reject(error);
    };
    // The stream's own decoder keeps a character whose bytes are split over two chunks whole.
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onError);
  });
}
