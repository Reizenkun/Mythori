const UNREADABLE = 'a failure whose text cannot be read';
const WITHHELD = 'a failure whose text holds the launch token';

// Any look at a thrown value can throw in its turn: a revoked proxy refuses even instanceof.
function messageOf(thrown: unknown): string | null {
  try {
    if (!(thrown instanceof Error)) {
      return null;
    }
    const message: unknown = thrown.message;
    const isReadable = typeof message === 'string' && message.trim() !== '';
    return isReadable ? message : null;
  } catch {
    return null;
  }
}

/**
 * The message of a failure, for a person to read. Never throws, whatever was thrown, and never
 * gives a text that holds the token.
 */
export function failureText(thrown: unknown, token: string): string {
  const message = messageOf(thrown);
  if (message === null) {
    return UNREADABLE;
  }
  // Every text holds the empty one, so an empty token would withhold every reason.
  const holdsToken = token !== '' && message.includes(token);
  return holdsToken ? WITHHELD : message;
}
