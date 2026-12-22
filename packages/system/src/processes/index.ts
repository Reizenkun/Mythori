export {
  KILL_DEADLINE_MS,
  killTree,
  plainWholeNumber,
  readProcessTable,
} from './system/kill-tree.ts';
export { isProcessAlive } from './system/process-alive.ts';
export {
  exitError,
  reasonText,
  runProgram,
  startError,
  windowsSystemProgram,
} from './system/run-program.ts';
export { startProgram } from './system/start-program.ts';
export { stopTree } from './system/stop-tree.ts';
export type { ProcessRow, TreeRoot } from './types/kill-tree.ts';
export type { StartedProgram } from './types/processes.ts';
