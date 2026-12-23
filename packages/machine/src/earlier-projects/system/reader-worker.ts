import { parentPort, workerData } from 'node:worker_threads';
import { readerAnswer } from '../tools/reader-answer.ts';

// The whole of the reading thread: `bounded-read.ts` starts it, and ends it when its time is over.
const { bytes, projectId } = workerData as { bytes: Uint8Array; projectId: string };
parentPort?.postMessage({ started: true });
parentPort?.postMessage(readerAnswer(bytes, projectId));
