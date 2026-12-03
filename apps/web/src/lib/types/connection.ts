import type { ShellFailure } from './shell.ts';

/** Where the backend's routes are and what every request to them carries. */
export interface Connection {
  baseUrl: string;
  headers: Record<string, string>;
  credentials: RequestCredentials;
}

/** The connection, the shell's failure that left the page without one, or the caller's stop. */
export type ConnectionAnswer =
  | { status: 'ready'; connection: Connection }
  | { status: 'failed'; failure: ShellFailure }
  | { status: 'stopped' };
