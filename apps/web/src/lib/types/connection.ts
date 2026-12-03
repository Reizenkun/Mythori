import type { ShellFailure } from './shell.ts';

/** Where the backend's routes are and what every request to them carries. */
export interface Connection {
  baseUrl: string;
  headers: Record<string, string>;
  credentials: RequestCredentials;
}

/** The connection, or the shell's failure that left the page without one. */
export type ConnectionAnswer =
  | { status: 'ready'; connection: Connection }
  | { status: 'failed'; failure: ShellFailure };
