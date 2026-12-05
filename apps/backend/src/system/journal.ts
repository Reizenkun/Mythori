/**
 * Writes one record to the backend's journal: standard error, which the shell writes to its log.
 * Standard output carries only the port line, which the shell reads.
 */
export function writeJournal(text: string): void {
  process.stderr.write(text);
}
