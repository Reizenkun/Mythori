/** A failure the shell names: a code to tell it apart by, and a detail for a person to read. */
export interface ShellFailure {
  code: string;
  detail: string;
}

/** The shell's answer to one call. needs_program: the page runs without the desktop program. */
export type ShellAnswer<T> =
  | { status: 'done'; value: T }
  | { status: 'needs_program' }
  | { status: 'failed'; failure: ShellFailure };

/** Where the backend listens on this machine, and the launch token it asks for. */
export interface BackendAddress {
  port: number;
  token: string;
}
