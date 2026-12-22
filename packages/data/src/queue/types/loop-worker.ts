/** The first line a worker of the kill test reads from its stdin. */
export interface WorkerSetup {
  /** The test database's address, password included: it reaches the worker on stdin alone. */
  connectionString: string;
  /** The worker's name, for its attempts and its sessions. */
  worker: string;
  /** How many jobs the worker runs at once. */
  atOnce: number;
}
