import { names, termsIn } from '../../name-matching/index.ts';
import type { Touch, TouchLine } from '../types/touched.ts';

/**
 * Whether the line says or names a changed fact itself, by one of the touches. A line that only
 * stands beside such a one is not touched, though the request for it may have held the fact too.
 */
export function isTouched(line: TouchLine, touches: readonly Touch[]): boolean {
  return touches.some((touch) => isTouchedBy(line, touch));
}

function isTouchedBy(line: TouchLine, touch: Touch): boolean {
  switch (touch.by) {
    case 'speaker':
      return line.speaker === touch.designation;
    case 'names':
      return touch.ownNames.some((name) => names(line.source, name, touch.otherNames));
    case 'term':
      return [line.source, line.speakerDisplay ?? ''].some(
        (text) => termsIn(text, [touch]).length > 0,
      );
    case 'unspoken':
      return line.speakerState === 'none' && line.kind === touch.lineKind;
  }
}
