/** One process in the system's process table: its id, its parent's id and its creation in Unix milliseconds. */
export interface ProcessRow {
  id: number;
  parent: number;
  createdMs: number;
}

/** The root of a process tree to kill: a process this program spawned. */
export interface TreeRoot {
  processId: number;
  /** Date.now() just before the process was spawned. */
  spawnedAtMs: number;
  /**
   * False once Node has seen the process exit. While it is true Node still holds the process,
   * so its id cannot be another process's.
   */
  isRunning(): boolean;
  /** Date.now() when Node saw the process exit; null while isRunning() is true. */
  exitSeenAtMs(): number | null;
}
