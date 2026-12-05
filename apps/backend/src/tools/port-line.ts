/** Marks the line on standard output that gives the shell the backend's port. */
export const PORT_LINE_PREFIX = 'MYTHORI_PORT=';

export function portLine(port: number): string {
  return `${PORT_LINE_PREFIX}${port}\n`;
}
