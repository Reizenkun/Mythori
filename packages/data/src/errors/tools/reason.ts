/** What stands in for a thrown value whose text cannot be read. */
export const UNREADABLE_REASON = 'an error whose text cannot be read';

/** How deep inner reasons are read: an aggregate this deep gives the stand-in for its own. */
const DEPTH_LIMIT = 8;
/** How many inner reasons are read in all: an aggregate can hold itself many times over. */
const INNER_LIMIT = 100;

/** How many inner reasons may still be read, and whether some were left out. */
interface Budget {
  left: number;
  leftOut: boolean;
}

/** The reason of a failure as text for a message or a log. Never throws. */
export function reasonOf(error: unknown): string {
  const budget: Budget = { left: INNER_LIMIT, leftOut: false };
  const reason = readReason(error, 0, budget);
  return budget.leftOut ? `${reason}; and more` : reason;
}

function readReason(value: unknown, depth: number, budget: Budget): string {
  try {
    if (!(value instanceof Error)) {
      return String(value);
    }
    const message: unknown = value.message;
    // A name with several addresses, such as localhost, fails as an AggregateError whose own
    // message is empty: its reasons are inside.
    const hasInnerReasons = message === '' && value instanceof AggregateError;
    if (!hasInnerReasons) {
      return String(message);
    }
    const inner: unknown = value.errors;
    if (depth === DEPTH_LIMIT || !Array.isArray(inner)) {
      return UNREADABLE_REASON;
    }
    const reasons: string[] = [];
    for (const each of inner) {
      if (budget.left === 0) {
        budget.leftOut = true;
        break;
      }
      budget.left -= 1;
      reasons.push(readReason(each, depth + 1, budget));
    }
    return reasons.join('; ');
  } catch {
    return UNREADABLE_REASON;
  }
}
