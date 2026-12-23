import type { FactKind } from '@mythori/shared/types/project/facts.ts';
import { names, namesOf, termsIn } from '../../name-matching/index.ts';
import type { AddressView, AppliedChange, FactWrite } from '../types/facts.ts';
import type { ChangedFact, Touch, TouchLine } from '../types/touched.ts';

type FieldOf<Fact extends FactKind> = keyof Extract<FactWrite, { fact: Fact }>['set'];

/** Which lines the change of the fact touches, by each field it is of. */
export function touchesOf(
  { before, after }: Pick<AppliedChange, 'before' | 'after'>,
  changed: ChangedFact,
): Touch[] {
  // A value that stood already and is only the human's since tells a request nothing new. A note
  // does: the human's mark is what sends it to more lines.
  const fields = Object.keys(after).filter(
    (field) => field === 'note' || after[field] !== (before?.[field] ?? null),
  );
  switch (changed.fact) {
    case 'character': {
      const { card, others } = changed;
      const says: Touch = { by: 'speaker', designation: card.source };
      const otherNames = others.flatMap((other) => namesOf(other));
      const named: Touch = { by: 'names', ownNames: namesOf(card), otherNames };
      const touches = (fields as FieldOf<'character'>[]).flatMap((field) => {
        switch (field) {
          case 'gender':
          case 'name':
          case 'note':
            return [says, named];
          // How a character speaks shows in no line that only names it.
          case 'manner':
            return [says];
          // No request tells it.
          case 'description':
            return [];
          default:
            return field satisfies never;
        }
      });
      return [...new Set(touches)];
    }
    case 'term':
      return (fields as FieldOf<'term'>[]).map((field) => {
        switch (field) {
          case 'target':
          case 'note':
            return { by: 'term', source: changed.source };
          default:
            return field satisfies never;
        }
      });
    case 'address':
      return (fields as FieldOf<'address'>[]).map((field) => {
        switch (field) {
          case 'form':
            return spokenBy(changed.voice);
          default:
            return field satisfies never;
        }
      });
    default:
      return changed satisfies never;
  }
}

function spokenBy(voice: AddressView['voice']): Touch {
  return 'speakerId' in voice
    ? { by: 'speaker', designation: voice.sourceName }
    : { by: 'unspoken', lineKind: voice.lineKind };
}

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
