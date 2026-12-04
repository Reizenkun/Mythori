/** Why a call of the file system failed, in the fewest words: its code, such as EPERM. */
export function causeOf(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const code = (error as NodeJS.ErrnoException).code;
  return code ?? error.message;
}
