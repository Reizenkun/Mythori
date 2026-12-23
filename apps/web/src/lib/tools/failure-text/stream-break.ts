import type { StreamBreak } from '../../types/events.ts';

/** Why the stream broke, for the technical details: codes and the program's own words, in English. */
export function breakDetail(reason: StreamBreak): string {
  switch (reason.kind) {
    case 'refused': {
      const status = `${reason.kind} ${reason.httpStatus}`;
      return reason.code === null ? status : `${status} ${reason.code}`;
    }
    case 'no_backend':
      return `${reason.kind} ${reason.failure.code}`;
    case 'handler':
      return `${reason.kind} ${reason.detail}`.trimEnd();
    default:
      return reason.kind;
  }
}
