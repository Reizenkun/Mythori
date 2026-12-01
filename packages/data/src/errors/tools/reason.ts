/** The reason of a failure as text for a message or a log. */
export function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  // A name with several addresses, such as localhost, fails as an AggregateError whose own
  // message is empty: its reasons are inside.
  const hasInnerReasons = error.message === '' && error instanceof AggregateError;
  if (hasInnerReasons) {
    return error.errors.map((inner) => reasonOf(inner)).join('; ');
  }
  return error.message;
}
